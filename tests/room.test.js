import { timingSafeEqual } from 'node:crypto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createContext, SourceTextModule } from 'node:vm'
import { digest } from '../voice/vault.js'

function pngHeader(edge) {
  const bytes=Buffer.alloc(33)
  bytes.write('89504e470d0a1a0a0000000d49484452',0,'hex')
  bytes.writeUInt32BE(edge*3,16)
  bytes.writeUInt32BE(edge*4,20)
  return bytes.toString('base64')
}

async function setup(idle=false) {
  const timers = new Map()
  const context = createContext({ crypto:{
    getRandomValues:crypto.getRandomValues.bind(crypto),
    subtle:{digest:crypto.subtle.digest.bind(crypto.subtle),timingSafeEqual}
  }, TextEncoder, TextDecoder, Response, URL, atob, btoa,
    setTimeout(fn, delay) { timers.set(delay,fn); return delay },
    clearTimeout(delay) { timers.delete(delay) }
  })
  const read = file => readFileSync(new URL('../voice/'+file,import.meta.url),'utf8')
  const worker = new SourceTextModule(read('index.js'), {context})
  const modules = {
    './sheets.js': read('sheets.js'),
    './vault.js': read('vault.js'),
    './history.js': read('history.js'),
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
  if (idle) return {room,timers,storage,key,post,worker,readTurn:worker.namespace.readTurn}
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
    if (path.startsWith('v1/idle/watch/')) return null
    assert.equal(path,'v1/idle/v2/'+source+'/clip-0.mav')
    reads++
    return new Response('pack')
  }}}
  room.engine = async args => {
    assert.equal(atob(args.idle),'pack')
    assert.equal(args.key,source)
    return {png:pngHeader(args.edge),edge:args.edge,feather:6,sides:'B',sideFrames:0,palette:'abc123ff9911'}
  }
  const get = id=>room.fetch(new Request('https://test/portrait',
    {headers:{Authorization:'Bearer '+key,'X-Muse-Revision':id}}))
  const {revision} = await post('avatar',{key:'not-used'})
  assert.match(revision,/^[a-f0-9]{64}$/)
  assert.equal((await get(source)).status,403)
  assert.equal((await get(revision)).headers.get('content-type'),'image/png')
  room.picture=null
  assert.equal((await post('avatar',{revision})).revision,revision)
  assert.equal(reads,2)
  const themed=await post('avatar',{theme:true,revision})
  assert.equal(themed.palette,'abc123ff9911')
  assert.equal(themed.revision,revision)
  const oldLarge=await digest('watch-sheet-v2-224/'+source)
  const engine=room.engine
  room.engine=async ()=>({png:'iVBORw0KGgo=',edge:224})
  assert.equal((await post('avatar',{theme:true,edge:224,revision:oldLarge})).revision,null)
  room.engine=engine
  const large=await post('avatar',{theme:true,edge:224,revision:oldLarge})
  assert.notEqual(large.revision,oldLarge)
  assert.equal(revision,await digest('watch-sheet-v4-pack-176/'+source))
  assert.equal(large.edge,224)
  assert.match(large.revision,/^[a-f0-9]{64}$/)
  assert.notEqual(large.revision,revision)
  assert.equal((await get(large.revision)).status,200)
  assert.equal((await get(revision)).status,200)
  assert.deepEqual(await post('admin/probe',{avatar:true,edge:224,theme:true}),
    {avatar:'ready',edge:224,bytes:33,source:'ESP32 memory',feather:6,sides:'B',sideFrames:0,theme:true})
  const before=reads
  await post('avatar',{edge:224,theme:true,fresh:true})
  assert.equal(reads,before)
  room.engine=async ()=>({error:'Portrait timeout'})
  assert.deepEqual(await post('admin/probe',{avatar:true,edge:224,fresh:true}),{avatar:'conversion timed out'})
  assert.equal(reads,before+1)
  assert.equal((await get(large.revision)).status,200)
  room.engine=engine
  assert.equal((await post('avatar',{edge:999})).revision,revision)
  storage.set('phone',(await digest(key)).slice(0,12))
  assert.equal((await get(revision)).status,403)
  assert.equal((await get(large.revision)).status,403)
  assert.equal((await post('avatar',{})).error,'Access denied')
})

test('pending outfit waits for a matching idle clip and never falls back to other packs', async () => {
  const {room, post} = await setup(true)
  const key = '4'.repeat(64)
  room.invoke = async () => ({key})
  let reads=0
  room.env={PACKS:{get:async path=>{
    if (path.startsWith('v1/idle/watch/')) return null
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
  room.engine=async ()=>({png:pngHeader(176)})
  assert.deepEqual(await post('admin/probe',{avatar:true}),{avatar:'ready',bytes:33,source:'ESP32'})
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

test('only the expected part can leave the room, including before completion',async()=>{
  const {room,post}=await setup(true)
  let emit,finish
  room.invoke=(_,args,fn)=>new Promise(resolve=>{emit=fn;finish=resolve})
  const job=await post('turn',{stream:true,audio:'clip'})
  const get=part=>post('result',{...job,part})
  assert.equal((await get(1)).error,'Reply expired')
  const first=get(0)
  emit({part:0,ms:2200,audio:'abcd'})
  assert.deepEqual(await first,{audio:'abcd',part:0,ms:2200,more:true})
  assert.equal((await get(0)).error,'Reply expired')
  assert.equal(room.lock,true)
  finish({part:1,ms:1234,audio:'efgh'})
  const last=await get(1)
  assert.equal(last.audio,'efgh')
  assert.equal(last.more,false)
  assert.equal(room.lock,false)
  assert.equal(room.job,null)
  assert.equal((await get(1)).error,'Reply expired')
})

test('split container chunks and truncated replies',async()=>{
  const {readTurn}=await setup(true)
  const response=new Response(new ReadableStream({
    start(controller) {
      const raw=JSON.stringify({clip:{part:0}})+'\n'+JSON.stringify({final:{part:1}})+'\n'
      for(const c of raw) controller.enqueue(new TextEncoder().encode(c))
      controller.close()
    }
  }),{headers:{'content-type':'application/x-ndjson'}})
  const parts=[]
  const result=await readTurn(response,part=>parts.push(part.part))
  assert.deepEqual(parts,[0])
  assert.equal(result.part,1)
  await assert.rejects(readTurn(new Response('{"clip":{}\n',{headers:{'content-type':'application/x-ndjson'}}),()=>{}))
})

test('a cancelled stream drops pending audio and does not admit a second call during cleanup',async()=>{
  const {room,post}=await setup(true)
  let finish
  room.invoke=()=>new Promise(resolve=>{finish=resolve})
  const job=await post('turn',{stream:true,audio:'clip'})
  const pending=room.job.pending
  assert.deepEqual(await post('result',{...job,cancel:true}),{cancelled:true})
  assert.equal(room.job,null)
  assert.equal(room.lock,true)
  finish({audio:'abcd',ms:20})
  await pending
  assert.equal(room.lock,false)
  assert.equal((await post('result',{...job,part:0})).error,'Reply expired')
})

test('continuous replies drain in order beyond a minute and renew their delivery timer',async()=>{
  const {room,timers,post}=await setup(true)
  room.invoke=async (_,args,emit)=>{
    assert.equal(args.continuous,true)
    for(let part=0;part<20;part++) emit({part,ms:3800,audio:'a'.repeat(13500)})
    return {part:20,ms:800,audio:'tail'}
  }
  const job=await post('turn',{audio:'test',stream:true,continuous:true})
  await room.job.pending
  const previous=timers.get(45000)
  for(let part=0;part<20;part++){
    const clip=await post('result',{...job,part})
    assert.equal(clip.part,part)
    assert.equal(room.job.queued,13500*(19-part))
  }
  assert.notEqual(timers.get(45000),previous)
  const last=await post('result',{...job,part:20})
  assert.equal(last.audio,'tail')
  assert.equal(last.more,false)
  assert.equal(room.job,null)
  assert.ok(!timers.has(45000))
})

test('worker bounds the unsent backlog, not the cumulative length of a healthy stream',async()=>{
  const {room,post}=await setup(true)
  room.invoke=async (_,args,emit)=>{
    for(let part=0;part<45;part++) emit({part,ms:3800,audio:'x'.repeat(13500)})
  }
  const job=await post('turn',{audio:'test',stream:true,continuous:true})
  await room.job.pending
  assert.deepEqual(await post('result',{...job,part:0}),{error:'Watch too slow'})
})

test('the stream parser accepts many small records but rejects oversized records',async()=>{
  const {readTurn}=await setup(true)
  const stream=text=>new Response(text,{headers:{'content-type':'application/x-ndjson'}})
  const clip=JSON.stringify({clip:{audio:'a'.repeat(14000)}})+'\n'
  let n=0
  await readTurn(stream(clip.repeat(22)+'{"final":{"done":true}}\n'),()=>n++)
  assert.equal(n,22)
  await assert.rejects(readTurn(stream('X'.repeat(181000)),()=>{}),/Oversize/)
})

test('growing mode is explicit on every batch, including a short single batch',async()=>{
  for (const count of [0,1]) {
    const {room,post}=await setup(true)
    room.invoke=async (_,args,emit)=>{
      assert.equal(args.growing,true)
      if (count) emit({part:0,ms:1600,audio:'abcd',growing:true})
      return {part:count,ms:200,audio:'tail',growing:true}
    }
    const job=await post('turn',{audio:'test',stream:true,continuous:true,growing:true})
    await room.job.pending
    for(let part=0;part<=count;part++){
      const clip=await post('result',{...job,part})
      assert.equal(clip.growing,true)
      assert.equal(clip.audio,part===count?'tail':'abcd')
    }
  }
})

test('never switch between independent and joined packets mid-reply',async()=>{
  const {room,post}=await setup(true)
  room.invoke=async (_,args,emit)=>{
    emit({part:0,ms:1600,audio:'abcd',growing:true})
    return {part:1,ms:200,audio:'tail'}
  }
  const job=await post('turn',{audio:'test',stream:true,continuous:true,growing:true})
  await room.job.pending
  assert.equal((await post('result',{...job,part:0})).error,'Reply interrupted')
})

test('only a fully linked status check wakes the container, without waiting or invoking Muse',async()=>{
  const {room,storage,post,key}=await setup(true)
  const approved=await digest(key)
  storage.put=async (name,value)=>{storage.set(name,value)}
  let release, probes=0, pending
  room.ctx.waitUntil=task=>{pending=task}
  room.invoke=()=>assert.fail('status must never contact Muse')
  room.engine=async payload=>{
    assert.deepEqual(Object.keys(payload),['health'])
    assert.equal(payload.health,true)
    probes++
    await new Promise(resolve=>{release=resolve})
  }
  storage.delete('phone')
  assert.ok((await post('status',{})).code)
  storage.set('phone',approved.slice(0,12))
  assert.equal((await post('status',{})).ready,true)
  assert.equal(probes,0)
  assert.equal((await post('status',{})).ready,true)
  assert.equal(probes,1)
  assert.ok(pending)
  await post('status',{})
  assert.equal(probes,1)
  release()
  await pending
  await post('status',{})
  assert.equal(probes,1)
  room.warmAfter=0
  room.lock=true
  await post('status',{})
  assert.equal(probes,1)
  room.lock=false
  room.engine=async()=>{throw Error('offline')}
  assert.equal((await post('status',{})).ready,true)
  await pending
  assert.equal(room.warming,null)
})

test('only capable clients receive 10 kbps and the phone cannot request 8 kbps',async t=>{
  const {room,post}=await withSql(t)
  const db=room.metrics()
  for (const adaptive of [false,true]) {
    let rate
    room.invoke=async(_,args)=>{
      rate=args.replyKbps
      return {audio:'abcd',ms:200,growing:true,part:0,timings:{replyKbps:rate||18}}
    }
    const job=await post('turn',{adaptive,replyKbps:8,audio:'clip',stream:true,continuous:true,growing:true})
    await room.job.pending
    assert.equal(rate,adaptive ? 10 : undefined)
    assert.equal(db.list().turns[0].replyKbps,rate||18)
    assert.ok((await post('result',{...job,part:0})).audio)
  }
})

test('recording telemetry ignores invalid or incomplete fields',async t=>{
  const {room}=await withSql(t)
  const db=room.metrics()
  for(const fields of [{recordKbps:'secret'},{recordKbps:Infinity},{recordKbps:0},
      {uploadBytes:-1},{uploadBytes:100},{uploadBytes:5.5},{questionBytes:300000}]) {
    const n=db.record({result:{audio:true}},{})
    db.attach(n,{totalMs:2000,startMs:30,recordKbps:14,questionBytes:100,uploadBytes:75,...fields},0)
    const row=db.list().turns[0]
    for(const key of ['recordKbps','questionBytes','uploadBytes']) assert.equal(row[key],undefined)
  }
})

test('cancellation preserves only numeric progress across a 3.2 s stall and queued batches',async t=>{
  for(const queued of [false,true]) {
    const {room,post,timers}=await withSql(t)
    let sendPart,abort
    room.invoke=(_,opts,emit)=>new Promise((resolve,reject)=>{
      sendPart=part=>emit({part,ms:1600,audio:'private-clip',growing:true,
        ...(part===2 ? {seal:{bytes:100,crc:99}} : {})})
      abort=()=>reject(Error('private-reason'))
    })
    const job=await post('turn',{audio:'private-question',stream:true,continuous:true,growing:true,early:queued})
    const pending=room.job.pending
    for(let part=0;part<2;part++){
      sendPart(part)
      assert.equal((await post('result',{...job,part})).ms,1600)
    }
    const longPoll=post('result',{...job,part:2})
    for(let i=0;i<100 && !timers.has(3500);i++) await new Promise(resolve=>setTimeout(resolve,1))
    timers.get(3500)()
    assert.deepEqual(await longPoll,{waiting:true})
    if(queued)sendPart(2)
    assert.deepEqual(await post('result',{...job,cancel:true}),{cancelled:true})
    abort()
    await pending
    const [row]=room.metrics().list().turns
    assert.equal(row.outcome,'cancelled')
    assert.equal(row.fast,queued)
    assert.equal(row.publishedMs,queued ? 4800 : 3200)
    assert.equal(row.headMs,queued ? 4800 : undefined)
    assert.equal(row.returnedMs,3200)
    assert.equal(row.publishedParts,queued ? 3 : 2)
    assert.equal(row.returnedParts,2)
    assert.equal(row.polls,3)
    assert.equal(row.emptyPolls,1)
    assert.ok(row.lastClipMs>=row.firstClipMs && row.lastPollMs>=row.lastReturnMs)
    assert.ok(row.cancelMs>=row.lastClipMs)
    assert.ok(!JSON.stringify(row).includes('private'))
    assert.ok(!JSON.stringify(row).includes(job.id))
  }
})

async function withSql(t) {
  const {DatabaseSync}=await import('node:sqlite')
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const state=await setup(true)
  const store=state.storage
  store.sql={exec(query,...values) {
    const rows=db.prepare(query).all(...values)
    return {toArray:()=>rows}
  }}
  store.getAlarm=async()=>store.due??null
  store.setAlarm=async due=>{store.due=due}
  return state
}

test('SQL history survives a room restart, keeps only timing fields and matches the phone once',async t=>{
  const {room,storage,post,worker}=await withSql(t)
  room.invoke=async()=>({audio:'private-audio',ms:200,reason:'private-error',
    timings:{clipMs:1234,replyMs:200,setupMs:-1,controlReused:true,access_token:'private-token',lookupMs:'secret',
      maxGapMs:1150, maxShortfallMs:750, gapAfterMs:400, gapNewResponse:1, audioChunks:7,
      maxWriteMs:'private',maxHoldMs:-1,responses:2,maxEmitMs:19, unknown:'private'}})
  const job=await post('turn',{audio:'private-question'})
  await room.job.pending
  const record={...job,recordKbps:13.6,questionBytes:16500,uploadBytes:15450,totalMs:1700,startMs:60,up:3.53,down:4.13,uploadMs:900,firstDataMs:1500,audio:'private'}
  assert.equal((await post('timing',record)).error,'Access denied')
  await post('result',job)
  assert.equal((await post('timing',{...record,id:'different'})).error,'Access denied')
  assert.equal((await post('timing',{...record,totalMs:-1})).ok,false)
  assert.equal((await post('timing',record)).ok,true)
  assert.equal((await post('timing',record)).error,'Access denied')
  const restarted=new worker.namespace.Room({storage,waitUntil(){}})
  const report=restarted.metrics().list()
  assert.equal(report.turns.length,1)
  const [row]=report.turns
  assert.equal(row.outcome,'reply')
  assert.equal(row.clipMs,1234)
  assert.equal(row.startMs,60)
  assert.equal(row.down,4.13)
  assert.equal(row.recordKbps,13.6)
  assert.equal(row.questionBytes,16500)
  assert.equal(row.uploadBytes,15450)
  assert.equal(row.controlReused,true)
  assert.equal(row.lookupMs,undefined)
  assert.equal(row.setupMs,undefined)
  assert.equal(row.maxGapMs,1150)
  assert.equal(row.maxShortfallMs,750)
  assert.equal(row.gapAfterMs,400)
  assert.equal(row.gapNewResponse,1)
  assert.equal(row.audioChunks,7)
  assert.equal(row.maxWriteMs,undefined)
  assert.equal(row.maxHoldMs,undefined)
  assert.equal(row.maxEmitMs,19)
  assert.equal(row.responses,2)
  const dump=JSON.stringify(storage.sql.exec('SELECT * FROM turn_metrics').toArray())
  assert.ok(!dump.includes('private') && !dump.includes(job.id) && !dump.includes('secret'))
  assert.ok(storage.due>Date.now())
})

test('bounded retention, failure classification and scheduled expiry during inactivity',async t=>{
  const {room,post,storage}=await withSql(t)
  const now=Date.now()
  const history=room.metrics()
  const saved={result:{audio:'unused'}}
  for(let i=0;i<501;i++) history.record(saved,{relayMs:i},now)
  history.record({cancelled:true},{relayMs:501},now)
  history.record({result:{error:'private'}},{relayMs:502},now)
  const list=await post('admin/metrics',{})
  assert.equal(list.turns.length,500)
  assert.equal(list.turns.at(-1).relayMs,3)
  assert.equal(list.turns[0].outcome,'failed')
  assert.equal(list.turns[1].outcome,'cancelled')
  assert.ok(Math.abs(storage.due-now-30*86400000)<61000)
  storage.sql.exec('UPDATE turn_metrics SET minute=minute-?',30*24*60)
  await room.alarm()
  assert.equal(storage.sql.exec('SELECT * FROM turn_metrics').toArray().length,0)
  assert.ok(storage.has('device') && storage.has('phone'))
})

test('the public Worker denies a phone token access to timing history',async()=>{
  const {worker,key}=await setup(true)
  const request=token=>new Request('https://test/admin/metrics',{method:'POST',headers:{
    authorization:'Bearer '+token,'content-length':'2'},body:'{}'})
  const calls=[]
  const env={ADMIN:'0'.repeat(64),ROOM:{
    idFromName(name){return name},
    get(name){calls.push(name); return {fetch:()=>Response.json({turns:[]})}}
  }}
  const result=await worker.namespace.default.fetch(request(key),env)
  assert.equal(result.status,403)
  assert.deepEqual(calls,[])
  assert.equal((await worker.namespace.default.fetch(request(env.ADMIN),env)).status,200)
  assert.deepEqual(calls,['watch'])
})

test('direct portrait uses only the paired identity on an R2 miss, caches the sheet and hides metadata', async () => {
  const {room,post} = await setup(true)
  const key='5'.repeat(64)
  let downloads=0
  room.env={PACKS:{get:async ()=>null}}
  room.invoke=async (_,args)=>{
    assert.equal(args.portrait,true)
    if(!args.idleKey) return {key}
    assert.equal(args.idleKey,key)
    assert.equal(args.edge,224)
    downloads++
    return {edge:224,feather:6,sides:'B',sideFrames:0,png:pngHeader(224),palette:'ff0000aabbcc',sourceWidth:512,sourceHeight:512}
  }
  const reply=await post('avatar',{edge:224,theme:true,idleKey:'a'.repeat(64)})
  assert.deepEqual(Object.keys(reply).sort(),['edge','palette','revision'])
  assert.equal(reply.palette,'ff0000aabbcc')
  assert.match(reply.revision,/^[0-9a-f]{64}$/)
  assert.equal((await post('admin/probe',{avatar:true,edge:224})).sourceWidth,512)
  assert.equal(downloads,1)
})

test('original wins over an existing pack, persists once and survives memory eviction',async()=>{
  const {room,post}=await setup(true)
  let key='9'.repeat(64), downloads=0, packs=0, writes=0, stored, mode='ok'
  room.invoke=async (_,args)=>{
    if(!args.idleKey) return {key}
    assert.equal(args.idleKey,key)
    downloads++
    if(mode==='changed') return {error:'Outfit changed'}
    if(mode==='offline') throw Error('offline')
    return {edge:224,feather:6,sides:'B',sideFrames:0,png:pngHeader(224),palette:'010203abcdef'}
  }
  room.env={PACKS:{
    async put(path,data,opts) {
      assert.match(path,/^v1\/idle\/watch\/v4\/[a-f0-9]{64}\.png$/)
      writes++
      stored={path,size:data.length,customMetadata:opts.customMetadata,data:data.slice(),
        async arrayBuffer(){return this.data.slice().buffer}}
      return {size:data.length}
    },
    async get(path){
      if(path.endsWith('.mav')) {packs++;return new Response('pack')}
      return stored?.path===path ? stored : null
    }
  }}
  room.engine=async ()=>({edge:224,feather:6,sides:'LR',sideFrames:3,png:pngHeader(224)})
  const request=()=>post('avatar',{theme:true,edge:224})
  const first=await request()
  assert.equal(first.palette,'010203abcdef')
  assert.equal(packs,0)
  assert.equal(writes,1)
  assert.notEqual(first.revision,await digest('watch-sheet-v3-224-f14/'+key))
  room.largePicture=null
  assert.deepEqual(await request(),first)
  assert.equal((await post('admin/probe',{avatar:true,edge:224,storedOnly:true})).source,'R2')
  assert.equal(downloads,1)
  assert.equal(writes,1)
  stored.data[31]^=1
  room.largePicture=null
  assert.deepEqual(await request(),first)
  assert.equal(downloads,2)
  key='8'.repeat(64)
  mode='changed'
  assert.equal((await request()).revision,null)
  assert.equal(packs,0)
  mode='offline'
  const old=await request()
  assert.match(old.revision,/^[a-f0-9]{64}$/)
  assert.equal(packs,1)
  assert.equal(writes,2)
  mode='ok'
  const next=await request()
  assert.notEqual(next.revision,old.revision)
  assert.equal(writes,3)
  assert.equal(packs,1)
  room.largePicture=null
  room.env.PACKS.put=async()=>{throw Error('read only')}
  room.env.PACKS.get=async path=>path.endsWith('.mav') ? new Response('pack') : null
  assert.deepEqual(await request(),next)
  room.largePicture=null
  mode='offline'
  const keep=await post('avatar',{edge:224,theme:true,revision:next.revision})
  assert.equal(keep.revision,null)
})

test('only a negotiated growing reply permits a seal, and the Worker forwards both checksums',async()=>{
  for(const early of [false,true]) {
    const {room,post}=await setup(true)
    const seal={bytes:300,crc:0x12345678}
    room.invoke=async (_,args,emit)=>{
      assert.equal(!!args.early,early)
      emit({part:0,audio:'abcd',ms:4800,growing:true,seal})
      return {part:1,audio:'abcd',ms:2600,growing:true,seal}
    }
    const job=await post('turn',{audio:'clip',stream:true,continuous:true,growing:true,early})
    await room.job.pending
    const first=await post('result',{...job,part:0})
    if(!early) assert.ok(first.error)
    else {
      assert.deepEqual(first.seal,seal)
      assert.deepEqual((await post('result',{...job,part:1})).seal,seal)
    }
  }
})
