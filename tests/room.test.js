import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createContext, SourceTextModule } from 'node:vm'
import { digest } from '../voice/vault.js'

async function setup(idle=false) {
  const timers = new Map()
  const context = createContext({ crypto, TextEncoder, Response, URL, atob, btoa,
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
  if (idle) return {room,storage,key,post}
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
  assert.deepEqual(results.find(r=>r.audio),{audio:'output',ms:100,relayMs:room.last.relayMs})
  assert.deepEqual(results.find(r=>r.error),{error:'Reply expired'})
  assert.equal(timers.has(3500),false)
  assert.ok(Number.isFinite(room.last.relayMs))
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
  assert.deepEqual(await get(),{audio:'output',ms:200,relayMs:room.last.relayMs})
  assert.deepEqual(await get(),{error:'Reply expired'})
})


test('avatar uses only the paired identity and refuses the wrong phone or revision', async () => {
  const {room,storage,key,post} = await setup(true)
  const source = '2'.repeat(64)
  let reads = 0
  room.invoke = async (_,args) => {
    assert.equal(args.portrait,true)
    return { key:source }
  }
  room.env = {PACKS:{get:async path => {
    assert.equal(path,'v1/idle/v2/'+source+'/clip-0.mav')
    reads++
    return new Response('pack')
  }}}
  room.engine = async args => {
    assert.equal(atob(args.idle),'pack')
    assert.equal(args.key,source)
    return {png:'iVBORw0KGgo='}
  }
  const get = id=>room.fetch(new Request('https://test/portrait',
    {headers:{Authorization:'Bearer '+key,'X-Muse-Revision':id}}))
  const {revision} = await post('avatar',{key:'not-used'})
  assert.match(revision,/^[a-f0-9]{64}$/)
  assert.equal((await get(source)).status,403)
  assert.equal((await get(revision)).headers.get('content-type'),'image/png')
  room.picture=null
  assert.equal((await post('avatar',{revision})).revision,revision)
  assert.equal(reads,1)
  storage.set('phone',(await digest(key)).slice(0,12))
  assert.equal((await get(revision)).status,403)
  assert.equal((await post('avatar',{})).error,'Access denied')
})

test('pending outfit waits for a matching idle clip and never falls back to other packs', async () => {
  const {room, post} = await setup(true)
  const key = '4'.repeat(64)
  room.invoke = async () => ({key})
  let reads=0
  room.env={PACKS:{get:async path=>{
    assert.equal(path,'v1/idle/v2/'+key+'/clip-0.mav')
    reads++
    return null
  }}}
  assert.equal((await post('avatar',{})).revision,null)
  assert.equal(reads,1)
  room.lock=true
  assert.equal((await post('avatar',{})).error,'Busy')
  assert.equal(reads,1)
})

test('private avatar probe reports only readiness and size without a voice turn', async () => {
  const {room, post} = await setup(true)
  room.invoke = async (_,args) => {
    assert.equal(args.portrait,true)
    return {key:'a'.repeat(64)}
  }
  room.env={PACKS:{get:async ()=>null}}
  assert.deepEqual(await post('admin/probe',{avatar:true}),{avatar:'clip pending'})
  room.env.PACKS.get=async ()=>new Response('pack')
  room.engine=async ()=>({png:'iVBORw0KGgo='})
  assert.deepEqual(await post('admin/probe',{avatar:true}),{avatar:'ready',bytes:8})
  assert.equal(room.lock,false)
})

test('long inputs have a separate limit from replies', async () => {
  const {room,post} = await setup(true)
  const audio='a'.repeat(288*1024/3*4)
  assert.deepEqual(await post('turn',{audio:audio+'aaaa'}),{error:'Clip size'})
  room.invoke=async (_,args)=>{
    assert.equal(args.audio.length,audio.length)
    return {audio:'b'.repeat(131076),ms:1000}
  }
  const job=await post('turn',{audio})
  assert.ok(job.id)
  await room.job.pending
  assert.deepEqual(await post('result',job),{error:'No reply'})
})
