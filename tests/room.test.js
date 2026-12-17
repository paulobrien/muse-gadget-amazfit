import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createContext, SourceTextModule } from 'node:vm'
import { digest } from '../voice/vault.js'

async function setup() {
  const timers = new Map()
  const context = createContext({ crypto, TextEncoder, Response, URL,
    setTimeout(fn, delay) { timers.set(delay,fn); return delay },
    clearTimeout(delay) { timers.delete(delay) }
  })
  const read = file => readFileSync(new URL('../voice/'+file,import.meta.url),'utf8')
  const worker = new SourceTextModule(read('index.js'), {context})
  const modules = {
    './vault.js': read('vault.js'),
    'cloudflare:workers': 'export class DurableObject { constructor(ctx) { this.ctx=ctx } }',
    '@cloudflare/containers': 'export class Container {} export function getContainer() { throw Error() }'
  }
  await worker.link(name => new SourceTextModule(modules[name], {context}))
  await worker.evaluate()
  const key = '1'.repeat(64)
  const storage = new Map([['phone',await digest(key)],['device',{}]])
  const room = new worker.namespace.Room({storage,waitUntil(){}})
  let complete
  room.invoke = () => new Promise(resolve => { complete = resolve })
  async function post(path,body) {
    const res = await room.fetch(new Request('https://test/'+path,{method:'POST',
      headers:{Authorization:'Bearer '+key},body:JSON.stringify(body)}))
    return res.json()
  }
  const job = await post('turn',{audio:'input'})
  assert.ok(job.id)
  return {room, timers, complete, get:() => post('result',job), post}
}

test('a ready answer wakes the phone and can only be consumed once', async () => {
  const {room, timers, complete, get, post} = await setup()
  assert.deepEqual(await post('result',{id:'wrong'}),{error:'Reply expired'})
  const calls = [get(),get()]
  for (let i=0; i<100 && !timers.has(3500); i++) await new Promise(resolve => setTimeout(resolve,1))
  assert.ok(timers.has(3500))
  complete({audio:'output',ms:100,timings:{engineMs:500}})
  const results = await Promise.all(calls)
  assert.deepEqual(results.find(r=>r.audio),{audio:'output',ms:100})
  assert.deepEqual(results.find(r=>r.error),{error:'Reply expired'})
  assert.equal(timers.has(3500),false)
  assert.equal(room.last.timings.engineMs,500)
  assert.equal(room.job,null)
})

test('the poll timeout leaves a slow answer available to the next request', async () => {
  const {timers, complete, get, room} = await setup()
  const poll = get()
  for (let i=0; i<100 && !timers.has(3500); i++) await new Promise(resolve => setTimeout(resolve,1))
  timers.get(3500)()
  assert.deepEqual(await poll,{waiting:true})
  complete({audio:'output',ms:200})
  await room.job.pending
  assert.deepEqual(await get(),{audio:'output',ms:200})
  assert.deepEqual(await get(),{error:'Reply expired'})
})
