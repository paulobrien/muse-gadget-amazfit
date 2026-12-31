import { timingSafeEqual } from 'node:crypto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createContext, SourceTextModule } from 'node:vm'
import { digest, vault } from '../voice/vault.js'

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
    subtle:{digest:crypto.subtle.digest.bind(crypto.subtle),timingSafeEqual,
      importKey:crypto.subtle.importKey.bind(crypto.subtle),encrypt:crypto.subtle.encrypt.bind(crypto.subtle),
      decrypt:crypto.subtle.decrypt.bind(crypto.subtle)}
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
    'cloudflare:workers': 'export class DurableObject { constructor(ctx,env) { this.ctx=ctx; this.env=env } }',
    '@cloudflare/containers': 'export class Container {} export function getContainer() { throw Error() }'
  }
  await worker.link(name => new SourceTextModule(modules[name], {context}))
  await worker.evaluate()
  const key = '1'.repeat(64)
  const storage = new Map([['phone',await digest(key)],['device',{}]])
  storage.put=storage.set
  const room = new worker.namespace.Room({storage,waitUntil(){}})
  room.portraitOwner=async()=>digest('test-pairing')
  let complete
  room.invoke = () => new Promise(resolve => { complete = resolve })
  async function post(path,body) {
    const res = await room.fetch(new Request('https://test/'+path,{method:'POST',
      headers:{Authorization:'Bearer '+key},body:JSON.stringify(body)}))
    return res.json()
  }
  async function template() {
    const module = new SourceTextModule(read('hosted.js'),{context})
    await module.link(name => name==='./index.js' ? worker : new SourceTextModule(modules[name],{context}))
    await module.evaluate()
    return module.namespace
  }
  if (idle) return {room,timers,storage,key,post,worker,template,readTurn:worker.namespace.readTurn}
  const job = await post('turn',{audio:'input'})
  assert.ok(job.id)
  return {room, timers, complete, get:() => post('result',job), post}
}

test('hosted relay checks configuration, proves ownership and requires explicit phone approval',async()=>{
  const {template}=await setup(true)
  const {default:entry,Room}=await template()
  const admin='ab'.repeat(32), vaultKey='cd'.repeat(32)
  const storage=new Map()
  storage.put=storage.set
  const env={RELAY_KEYS:admin+vaultKey,PACKS:{},ENGINE:{},ROOM:{
    idFromName:name=>name,get:name=>{assert.equal(name,'watch');return room}
  }}
  const room=new Room({storage},env)
  const health=new Request('https://test/health')
  for (const invalid of [undefined,'',admin,admin+admin,'0'.repeat(64)+vaultKey,'x'.repeat(128)]) {
    assert.equal((await entry.fetch(health,{...env,RELAY_KEYS:invalid})).status,503)
  }
  for (const binding of ['ROOM','PACKS','ENGINE'])
    assert.equal((await entry.fetch(health,{...env,[binding]:null})).status,503)
  const info=await (await entry.fetch(health,env)).json()
  assert.equal(info.owner,await digest(admin))
  assert.equal(info.service,'muse-watch-relay')
  assert.ok(!JSON.stringify(info).includes(admin) && !JSON.stringify(info).includes(vaultKey))
  async function post(path,token,data={},http=200) {
    const body=JSON.stringify(data)
    const response=await entry.fetch(new Request('https://test/'+path,{method:'POST',
      headers:{Authorization:'Bearer '+token,'Content-Length':String(body.length)},body}),env)
    assert.equal(response.status,http,path)
    if (http===200) return response.json()
  }
  const phone=await post('link','')
  await post('admin/check',phone.key,{},403)
  await post('admin/phone',admin,{code:phone.code},403)
  const check=()=>post('status',phone.key,{setup:true})
  assert.equal((await check()).step,'computer')
  const {id}=await post('admin/setup',admin,{step:'open'})
  assert.equal((await check()).code,phone.code)
  assert.equal((await post('admin/setup',admin,{id,step:'poll'})).code,phone.code)
  assert.equal(storage.has('phone'),false)
  await post('admin/setup',admin,{id,step:'approve',code:phone.code})
  assert.equal((await check()).step,'muse')
  const device={node_id:'node',access_token:'mock',refresh_token:'mock',api_url_v2:'',noise_host:'',vm_id:'vm'}
  await post('admin/pair',admin,device)
  assert.equal(storage.get('device').access_token,undefined)
  assert.deepEqual(await vault(vaultKey,null,storage.get('device')),device)
  assert.equal((await check()).step,'ready')
})

test('only changed 224px avatars opt into a separate authenticated still',async()=>{
  const {room,key,post}=await setup(true)
  const id='d'.repeat(64)
  room.env={}
  room.updatePicture=async()=>{room.publishPicture('largePicture',{data:new Uint8Array(80)},id);return id}
  let count=0
  room.engine=async body=>{
    count++
    assert.ok(body.previewFrame)
    const bytes=Buffer.from(pngHeader(224),'base64')
    bytes.writeUInt32BE(224,16)
    bytes.writeUInt32BE(224,20)
    return {png:bytes.toString('base64')}
  }
  const options={edge:224,preview:true}
  assert.equal((await post('avatar',{edge:224})).preview,undefined)
  assert.equal((await post('avatar',{...options,revision:id})).preview,undefined)
  assert.equal(count,0)
  const {revision,preview}=await post('avatar',options)
  assert.equal(revision,id)
  assert.match(preview,/^[a-f0-9]{64}$/)
  assert.notEqual(preview,id)
  assert.equal((await post('avatar',{...options,revision:id,test:true})).preview,preview)
  assert.equal(count,1)
  const get=async (auth,rev)=>room.fetch(new Request('https://test/portrait',
    {headers:{Authorization:'Bearer '+auth,'X-Muse-Revision':rev}}))
  assert.equal((await get('wrong',preview)).status,403)
  assert.equal((await (await get(key,preview)).arrayBuffer()).byteLength,33)
  assert.equal((await (await get(key,id)).arrayBuffer()).byteLength,80)
  room.previewPicture=null
  room.engine=async()=>({png:pngHeader(224)})
  assert.equal((await post('avatar',options)).preview,undefined)
})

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


async function credentialFixture() {
  const {room,storage,key}=await setup(true)
  delete room.invoke
  room.env={VAULT:key}
  const saved=await vault(key,{node_id:'test-device',vm_id:'mine',refresh_token:'before',access_token:'old'})
  storage.set('device',saved)
  const read=()=>vault(key,null,storage.get('device'))
  return {room,storage,saved,read}
}

test('simultaneous avatar and voice lease rejections share one encrypted renewal before retry',async()=>{
  const {room,saved,read}=await credentialFixture()
  let renewals=0,retries=0
  room.engine=async payload=>{
    if (payload.renewOnly) {
      assert.deepEqual(Object.keys(payload).sort(),['device','renewOnly'])
      renewals++
      await new Promise(resolve=>setTimeout(resolve,10))
      return {rotate:{access_token:'new',refresh_token:'after'}}
    }
    if (payload.device.access_token==='old') return {renew:true}
    assert.equal((await read()).refresh_token,'after')
    assert.equal(payload.device.access_token,'new')
    retries++
    return {ok:true}
  }
  const results=await Promise.all([room.invoke(saved,{portrait:true}),room.invoke(saved,{audio:'synthetic'})])
  assert.ok(results.every(r=>r.ok))
  assert.ok((await room.invoke(saved,{portrait:true})).ok)
  assert.equal(renewals,1)
  assert.equal(retries,3)
})

test('renewal errors stop at one attempt, preserve the vault and never release cached artwork',async()=>{
  const {room,saved,storage}=await credentialFixture()
  let renewals=0,checks=0
  room.engine=async p=>{
    if (!p.renewOnly) { checks++; return {renew:true} }
    renewals++
    return {error:'Pair Muse again'}
  }
  const info={}
  assert.equal(await room.watchOutfit(saved,info),null)
  assert.equal(info.avatar,'lookup unavailable')
  assert.equal(storage.get('device'),saved)
  assert.equal(renewals,1)
  assert.equal(checks,1)
  room.engine=async p=>{
    if (p.renewOnly) { renewals++; return {rotate:{access_token:'new',refresh_token:'after'}} }
    checks++
    return {renew:true}
  }
  assert.equal((await room.invoke(saved,{portrait:true})).error,'Refresh failed')
  assert.equal(renewals,2)
  assert.equal(checks,3)
})

test('concurrent unreachable portraits share one wake and retry the paired identity once', async () => {
  const {room,timers,storage,key}=await setup(true)
  storage.put=storage.set
  let wakes=0,checks=0
  room.invoke=async (_,payload)=>{
    assert.equal(payload.portrait,true)
    if (payload.wakePortrait) { wakes++; return {wakeStatus:202} }
    return ++checks<=2 ? {reason:'unreachable'} : {key}
  }
  const attempts=[room.portraitKey({},{}),room.portraitKey({},{})]
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(wakes,1)
  timers.get(3500)()
  assert.deepEqual(await Promise.all(attempts),[key,key])
  assert.equal(checks,4)
  assert.equal(await room.wakePortrait({}),'cooldown')
  assert.equal(wakes,1)
})

test('a wake acknowledgement never substitutes for a verified identity',async()=>{
  const {room,post}=await setup(true)
  let checks=0
  room.wakePortrait=async ()=>'accepted'
  room.invoke=async ()=>{ checks++; return {reason:'unreachable'} }
  assert.deepEqual(await post('admin/probe',{avatar:true}),{avatar:'Muse unreachable',wake:'accepted'})
  assert.equal(checks,2)
  assert.deepEqual(await post('avatar',{edge:224}),{revision:null,edge:224})
  assert.equal(checks,4)
})

test('avatar wake respects throttling, refusals, identity failure and read-only probes', async () => {
  const {room,storage,post}=await setup(true)
  storage.put=storage.set
  for (const reason of ['lookup','forbidden','unpaired','auth_rejected',undefined]) {
    room.invoke=async (_,p)=>{ assert.ok(!p.wakePortrait); return {reason} }
    assert.equal(await room.portraitKey({},{}),null)
  }
  room.invoke=async (_,p)=>{ assert.ok(!p.wakePortrait); return {reason:'unreachable'} }
  assert.deepEqual(await post('admin/probe',{avatar:true,storedOnly:true}),{avatar:'Muse unreachable'})
  assert.equal(storage.has('portraitWake'),false)
  for (const [wakeStatus,retryAfter,seconds] of [[403,null,600],[404,null,600],[429,120,120],[503,180,180],[429,null,60]]) {
    storage.delete('portraitWake')
    let wakes=0
    room.invoke=async (_,p)=>{
      if (p.wakePortrait) { wakes++; return {wakeStatus,retryAfter} }
      return {reason:'unreachable'}
    }
    const before=Date.now()
    assert.equal(await room.portraitKey({},{}),null)
    assert.ok(storage.get('portraitWake').until>=before+seconds*1000)
    assert.equal(await room.portraitKey({},{}),null)
    assert.equal(wakes,1)
  }
})

async function outfitFixture() {
  const ctx=await setup(true)
  const {room,post}=ctx
  const files=new Map()
  const source='b'.repeat(64)
  const idle=await digest('watch-sheet-v4-muse-224/'+source)
  const motion=await digest('watch-motion-v1/'+source)
  room.env={PACKS:{
    async put(path,data,options) {
      files.set(path,{size:data.length,customMetadata:options.customMetadata,
        async arrayBuffer(){return data.slice().buffer}})
      return true
    },
    async get(path) {return files.get(path)}
  }}
  const art={edge:224,feather:6,sides:'B',sideFrames:2,palette:'fedcba876543',png:pngHeader(224)}
  room.invoke=async (_,opts)=>opts.idleKey ? art : {key:source}
  const read=()=>post('avatar',{edge:224,theme:true})
  const poses=parent=>post('avatar',{motion:true,parent})
  const offline=()=>{
    room.largePicture=room.motionPicture=null
    room.wakePortrait=async()=>'refused'
    room.invoke=async(_,opts)=>{
      assert.ok(!opts.idleKey)
      return {reason:'unreachable'}
    }
  }
  return {...ctx,files,source,idle,motion,read,poses,offline}
}

test('watch downloads a breathing outfit and both poses without idle, then upgrades the same revision',async()=>{
  const {room,post,source,idle,motion,read,poses,offline,files}=await outfitFixture()
  let hasIdle=false, stillCalls=0, motions=0, idleCalls=0
  const art={edge:224,feather:6,sides:'B',sideFrames:0,png:pngHeader(224)}
  const live=async(_,o)=>{
    if (!o.idleKey) return {key:source,hasIdle,motionMask:3}
    assert.equal(o.idleKey,source)
    if (o.motion) {motions++; return {...art,motionMask:3}}
    if (o.still) {stillCalls++; return art}
    idleCalls++
    return art
  }
  room.invoke=live
  const first=await read()
  assert.equal(first.revision,await digest('watch-breath-v1/'+source))
  assert.notEqual(first.revision,idle)
  assert.equal((await poses(first.revision)).revision,motion)
  assert.equal(files.size,2)
  assert.equal((await post('admin/probe',{avatar:true,edge:224,storedOnly:true})).source,'Breathing cache')
  assert.deepEqual([stillCalls,motions,idleCalls],[1,1,0])
  offline()
  assert.deepEqual(await read(),first)
  assert.equal((await poses(first.revision)).revision,motion)
  room.invoke=live
  hasIdle=true
  const upgrade=await post('avatar',{edge:224,theme:true,revision:first.revision})
  assert.equal(upgrade.revision,idle)
  assert.equal((await poses(idle)).revision,motion)
  assert.deepEqual([stillCalls,motions,idleCalls],[1,1,1])
  assert.equal(files.size,3)
})

test('pose downloads are independent of a failed still and cannot attach to another outfit',async()=>{
  const {room,post,source,read,files,poses}=await outfitFixture()
  const jobs=[]
  room.ctx.waitUntil=p=>jobs.push(p)
  room.invoke=async(_,o)=>{
    if (!o.idleKey) return {key:source,hasIdle:false,motionMask:1}
    if (o.still) return {error:'Image unavailable'}
    assert.equal(o.motion,true)
    return {edge:224,feather:6,sides:'B',sideFrames:0,png:pngHeader(224),motionMask:1}
  }
  assert.equal((await read()).revision,null)
  await Promise.all(jobs)
  assert.equal(files.size,1)
  assert.equal(room.motionPicture,undefined)
  assert.equal((await poses('0'.repeat(64))).revision,null)
  assert.equal((await post('admin/probe',{motion:true})).source,'R2')
})

test('a single available pose upgrades to two without waiting for an idle movie',async()=>{
  const {room,source,read,poses}=await outfitFixture()
  let motionMask=2
  room.invoke=async(_,o)=>!o.idleKey ? {key:source,hasIdle:false,motionMask} :
    {edge:224,feather:6,sides:'B',sideFrames:0,png:pngHeader(224),motionMask}
  const single=await read()
  const one=await poses(single.revision)
  assert.ok(one.revision)
  motionMask=3
  const full=await read()
  assert.notEqual(single.revision,full.revision)
  assert.equal((await poses(single.revision)).revision,null)
  const both=await poses(full.revision)
  assert.ok(both.revision)
  assert.notEqual(both.revision,one.revision)
})

test('latest pairing sheets survive memory loss, fail closed and update together',async()=>{
  const {room,storage,post,files,read,poses,idle,motion,offline,key}=await outfitFixture()
  const first=await read()
  assert.equal(first.revision,idle)
  assert.equal((await poses(idle)).revision,motion)
  assert.equal(files.size,2)
  offline()
  assert.deepEqual(await read(),first)
  assert.equal((await poses('c'.repeat(64))).revision,null)
  assert.equal((await poses(idle)).revision,motion)
  for (const id of [idle,motion]) {
    const image=await room.fetch(new Request('https://test/portrait',
      {headers:{Authorization:'Bearer '+key,'X-Muse-Revision':id}}))
    assert.equal(image.status,200)
    assert.equal((await image.arrayBuffer()).byteLength,33)
  }
  assert.equal((await post('admin/probe',{avatar:true,edge:224})).source,'Last known')
  assert.equal((await post('admin/probe',{avatar:true,edge:224,storedOnly:true})).avatar,'Muse unreachable')
  const owner=room.portraitOwner
  room.portraitOwner=async()=>digest('different device')
  assert.equal((await read()).revision,null)
  room.portraitOwner=owner
  for (const reason of ['lookup','auth_rejected','unpaired','forbidden',undefined]) {
    room.invoke=async()=>({reason})
    assert.equal((await read()).revision,null)
    assert.equal((await poses(idle)).revision,null)
  }
  offline()
  const path='v1/idle/watch/v4/'+idle+'.png'
  const saved=files.get(path)
  files.set(path,{...saved,customMetadata:{...saved.customMetadata,sha:'0'.repeat(64)}})
  assert.equal((await read()).revision,null)
  files.set(path,saved)
  room.invoke=async (_,opts)=>opts.idleKey ? {error:'No idle clip'} : {key:'d'.repeat(64)}
  assert.equal((await read()).revision,null)
  assert.notEqual(storage.get('lastPortrait').idle,idle)
  offline()
  assert.equal((await read()).revision,null)
  assert.equal((await poses(idle)).revision,null)
})

test('one-time admin migration validates both sheets and the phone cannot override it',async()=>{
  const {room,storage,post,read,poses,idle,motion,offline}=await outfitFixture()
  const original=await read()
  await poses(idle)
  storage.delete('lastPortrait')
  offline()
  const seedPortrait={idle,motion}
  assert.equal((await post('avatar',{edge:224,seedPortrait})).revision,null)
  assert.equal((await post('admin/probe',{seedPortrait:{idle,motion:'a'.repeat(64)}})).error,'Access denied')
  assert.equal(storage.has('lastPortrait'),false)
  assert.deepEqual(await post('admin/probe',{seedPortrait}),{seeded:true})
  assert.deepEqual(await post('admin/probe',{seedPortrait:{idle:motion,motion:idle}}),{seeded:false})
  assert.deepEqual(await read(),original)
  assert.equal((await poses(idle)).revision,motion)
  room.invoke=async(_,opts)=>opts.idleKey ?
    {edge:224,feather:6,sides:'B',sideFrames:2,png:pngHeader(224)} : {key:'e'.repeat(64)}
  const newer=await read()
  assert.notEqual(newer.revision,idle)
  const next=await poses(newer.revision)
  assert.notEqual(next.revision,motion)
  offline()
  assert.deepEqual(await read(),newer)
  assert.deepEqual(await poses(newer.revision),next)
})

test('late live identity cannot overwrite a more recent confirmation',async()=>{
  const {room,storage}=await outfitFixture()
  let finish
  room.invoke=()=>new Promise(resolve=>{finish=resolve})
  const earlier=room.watchOutfit({},{})
  room.invoke=async()=>({key:'f'.repeat(64)})
  const later=await room.watchOutfit({},{})
  finish({key:'a'.repeat(64)})
  assert.equal(await earlier,null)
  assert.equal(storage.get('lastPortrait').idle,later.idle)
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

test('response-aware Fast streams forward multiple sealed files and an explicit end only after a response',async t=>{
  for(const mode of ['normal','finished','unsealed','legacy']) {
    const {room,post}=await withSql(t)
    const seal={bytes:300,crc:0x12345678,response:true}
    room.invoke=async (_,args,emit)=>{
      assert.equal(!!args.multi,mode!=='legacy')
      for (let part=0;part<3;part++)
        emit({part,audio:'abcd',ms:600,growing:true,seal:mode==='unsealed'?undefined:seal})
      if(mode==='normal') return {part:3,followUp:true,audio:'abcd',ms:2000,growing:true,seal:{bytes:300,crc:1}}
      return {part:3,growing:true,finished:true,followUp:true}
    }
    const job=await post('turn',{audio:'clip',stream:true,continuous:true,growing:true,early:true,multi:mode!=='legacy'})
    await room.job.pending
    if(['legacy','unsealed'].includes(mode)) {
      assert.ok((await post('result',{...job,part:0})).error)
      continue
    }
    assert.equal(room.job.progress.headMs,600)
    const latest=(await post('admin/metrics',{})).turns[0]
    assert.equal(latest.firstBatchMs,600)
    assert.equal(latest.headReadyMs,latest.firstClipMs)
    for(let part=0;part<3;part++) assert.deepEqual((await post('result',{...job,part})).seal,seal)
    const last=await post('result',{...job,part:3})
    assert.equal(latest.followUp,undefined)
    assert.equal(last.followUp,true)
    assert.equal(!!last.finished,mode==='finished')
    assert.equal(!!last.audio,mode==='normal')
  }
})

test('chat rotates the owner handle, rejects stale continuations and releases on Done', async()=>{
  const {room,storage,key,post}=await setup(true)
  const seen=[]
  const answer=async o=>{
    seen.push(o)
    if(o.chatControl) return {ok:true}
    return {audio:'sample',part:0,growing:true,ms:1400,seal:{bytes:32,crc:35}}
  }
  room.invoke=(_,o)=>answer(o)
  room.engine=answer
  const input={audio:'test',stream:true,continuous:true,growing:true,early:true,multi:true,chat:true}
  const first=await post('turn',input)
  assert.equal(first.chat,true)
  assert.equal((await post('result',{...first,part:0})).ms,1400)
  assert.equal((await post('conversation',{...first,action:'ready'})).ok,true)
  storage.set('phone','3'.repeat(64))
  assert.equal((await post('conversation',{...first,action:'done'})).error,'Access denied')
  storage.set('phone',await digest(key))
  assert.equal((await post('conversation',{...first,action:'speak'})).ok,true)
  const second=await post('turn',{...input,previous:first.id})
  assert.notEqual(second.id,first.id)
  assert.equal((await post('result',{...second,part:0})).ms,1400)
  assert.equal((await post('turn',{...input,previous:first.id})).error,'Chat ended')
  assert.equal((await post('conversation',{...first,action:'done'})).error,'Access denied')
  assert.equal((await post('conversation',{...second,action:'done'})).ok,true)
  assert.equal((await post('turn',{...input,previous:second.id})).error,'Chat ended')
  assert.equal(room.chat,null)
  assert.deepEqual(seen.map(o=>o.chatControl || o.previous || 'new'),['new','ready','speak',first.id,'done'])
})

test('a motion sheet can only be fetched for the linked outfit',async()=>{
  const {room,post}=await setup(true)
  let conversions=0
  const key='4'.repeat(64)
  room.env={PACKS:{get:async()=>null,put:async()=>true}}
  room.invoke=async(_,o)=>{
    if (!o.motion) return {key}
    conversions++
    assert.equal(o.idleKey,key)
    return {png:pngHeader(224),edge:224,feather:6,sides:'B',sideFrames:0}
  }
  assert.equal((await post('avatar',{motion:true,parent:key})).revision,null)
  assert.equal(conversions,0)
  const parent=await digest('watch-sheet-v4-muse-224/'+key)
  const a=await post('avatar',{motion:true,parent})
  assert.equal(a.motion,true)
  assert.equal(a.revision,await digest('watch-motion-v1/'+key))
  assert.equal(conversions,1)
})

test('opt-in reaction sheets honour the parent, supplied mask, cache and older clients',async()=>{
  const {room,post,source,read,offline}=await outfitFixture()
  let extraMask=5,count=0
  const art={edge:224,feather:6,sides:'B',sideFrames:0,png:pngHeader(224)}
  room.invoke=async(_,o)=>{
    if (!o.idleKey) return {key:source,hasIdle:true,motionMask:0,extraMask}
    if (o.extra) { count++; return {...art,motionMask:extraMask} }
    return art
  }
  const normal=await read()
  assert.equal(normal.extra,undefined)
  const query=()=>post('avatar',{edge:224,theme:true,extras:true})
  const newer=await query()
  assert.equal(newer.revision,normal.revision)
  assert.match(newer.extra,/^[a-f0-9]{64}$/)
  const reactions=parent=>post('avatar',{motion:true,extra:true,parent})
  assert.equal((await reactions('a'.repeat(64))).revision,null)
  const first=await reactions(newer.revision)
  assert.equal(first.revision,newer.extra)
  assert.equal(first.mask,5)
  assert.equal((await reactions(newer.revision)).revision,first.revision)
  assert.equal(count,1)
  extraMask=7
  const full=await query()
  assert.notEqual(full.extra,newer.extra)
  assert.equal((await reactions(full.revision)).mask,7)
  assert.equal(count,2)
  offline()
  assert.equal((await reactions(full.revision)).revision,full.extra)
})

test('avatar history distinguishes background, timed test and foreground, rejects unauthorised and raw fields',async t=>{
  const {room,storage,post,key,worker}=await withSql(t)
  const revision='a'.repeat(64)
  room.updatePicture=async()=>{room.publishPicture('largePicture',{data:new Uint8Array(75)},revision);return revision}
  await post('avatar',{origin:'hourly',screen:'off',edge:224})
  await post('avatar',{origin:'foreground',edge:224,revision})
  const headers={authorization:'Bearer '+key,'x-muse-revision':revision,'x-muse-origin':'test','x-muse-screen':'on'}
  await room.fetch(new Request('https://test/portrait',{headers}))
  await post('avatar-event',{origin:'hourly',screen:'off',part:'preview',action:'failedFile',attempt:3,percent:0,secret:'private'})
  await post('avatar-event',{origin:'private',screen:'private',action:'cacheHit',part:revision,bytes:999999999})
  const rows=(await post('admin/avatar-history',{})).events
  assert.deepEqual(rows.map(x=>x.action),['cacheHit','failedFile','download','current','lookup','ready','lookup'])
  assert.equal(rows[1].percent,0)
  assert.equal(rows[2].origin,'test')
  assert.equal(rows[2].bytes,75)
  assert.equal(rows[3].origin,'foreground')
  assert.equal(rows[6].screen,'off')
  assert.equal(rows[6].origin,'hourly')
  assert.ok(!JSON.stringify(rows).includes('private') && !JSON.stringify(rows).includes(revision))
  assert.equal(rows[0].bytes,undefined)
  assert.ok(storage.due>Date.now())
  const bad=await room.fetch(new Request('https://test/avatar-event',{method:'POST',headers:{authorization:'Bearer bad'},body:'{}'}))
  assert.equal(bad.status,403)
  const denied=await worker.namespace.default.fetch(new Request('https://test/admin/avatar-history',
    {method:'POST',headers:{authorization:'Bearer '+key,'content-length':'2'},body:'{}'}),{ADMIN:'0'.repeat(64)})
  assert.equal(denied.status,403)
  for(let n=0;n<500;n++) room.metrics().avatar('test','off','preview','sent')
  assert.equal((await post('admin/avatar-history',{})).events.length,500)
  storage.sql.exec('UPDATE avatar_events SET minute=minute-?',30*24*60)
  await room.alarm()
  assert.equal(storage.sql.exec('SELECT * FROM avatar_events').toArray().length,0)
})

test('0.5.11 scopes the outfit to the pairing and source across breathing, partial and full animation',async()=>{
  const {room,post,source,offline,read}=await outfitFixture()
  let key=source, hasIdle=false, motionMask=0, extraMask=0
  const art={edge:224,feather:6,sides:'B',sideFrames:0,png:pngHeader(224)}
  room.invoke=async (_,opts)=>opts.idleKey ? {...art,motionMask} : {key,hasIdle,motionMask,extraMask}
  const get=()=>post('avatar',{edge:224,theme:true,extras:true,outfitInfo:true})
  const a=await get()
  assert.match(a.outfit,/^[0-9a-f]{64}$/)
  assert.notEqual(a.outfit,key)
  assert.equal(a.breathing,true)
  assert.equal(a.motionMask,0)
  assert.equal(a.extraMask,0)
  assert.equal((await read()).outfit,undefined)
  hasIdle=true
  motionMask=1
  const b=await get()
  assert.equal(b.outfit,a.outfit)
  assert.notEqual(b.revision,a.revision)
  assert.equal(b.breathing,false)
  assert.equal(b.motionMask,1)
  motionMask=3
  extraMask=7
  const c=await get()
  assert.notEqual(c.motionRevision,b.motionRevision)
  assert.equal(c.extraMask,7)
  assert.equal(c.outfit,b.outfit)
  key='3'.repeat(64)
  const other=await get()
  assert.notEqual(other.outfit,c.outfit)
  assert.equal((await room.outfitInfo(c.revision)).outfit,undefined)
  room.portraitOwner=async()=>digest('another pairing')
  const paired=await get()
  assert.notEqual(paired.outfit,other.outfit)
  offline()
  const fallback=await get()
  assert.equal(fallback.outfit,paired.outfit)
  assert.equal(fallback.lastKnown,true)
  assert.equal((await read()).lastKnown,undefined)
  const check=await post('admin/check',{})
  assert.equal(check.avatarProtocol,2)
  assert.equal(check.active,false)
  room.lock=true
  assert.equal((await post('admin/check',{})).active,true)
})

test('avatar decisions retain only fixed labels and timing in private history',async t=>{
  const {post}=await withSql(t)
  const actions=['instant','noHint','hintExpired','baseChanged','slotChanged','fileMissing','fileChanged',
    'noBaseline','hintInvalid','hintSaved','hintFailed','sameOutfit','newOutfit','sameOnWatch','waitIdle',
    'waitMotion','waitExtra','lastKnown','cooldown','previewMiss']
  for (const action of actions) {
    const result=await post('avatar-event',{action,part:'preview',origin:'foreground',elapsedMs:123,
      path:'secret file',outfit:'1'.repeat(64)})
    assert.equal(result.ok,true)
  }
  assert.equal((await post('avatar-event',{action:'untrusted'})).ok,undefined)
  const {events}=await post('admin/avatar-history',{})
  assert.deepEqual(events.map(e=>e.action),actions.reverse())
  assert.ok(!JSON.stringify(events).includes('secret') && !JSON.stringify(events).includes('1111111111'))
})

test('0.5.12 timer events accept bounded timing data only and remain private',async t=>{
  const {post}=await withSql(t)
  assert.equal((await post('admin/check',{})).retryTimers,true)
  for(const action of ['timerSet','timerFired','timerCancelled','timerExpired']) {
    const result=await post('avatar-event',{action,part:'muse',origin:'test',elapsedMs:301000,
      lateMs:241000,dueMs:60000,skipped:2,device:'private',url:'private'})
    assert.equal(result.ok,true)
  }
  await post('avatar-event',{action:'timerFired',dueMs:12345,lateMs:-1,skipped:5})
  await post('avatar-event',{action:'timerSet',dueMs:'60000',lateMs:1800001,skipped:0.25})
  await post('avatar-event',{action:'retry',dueMs:60000,lateMs:5,skipped:1})
  const rows=(await post('admin/avatar-history',{})).events
  assert.equal(rows.length,7)
  for (const e of rows.slice(0,3)) {
    assert.equal(e.lateMs,undefined)
    assert.equal(e.dueMs,undefined)
    assert.equal(e.skipped,undefined)
  }
  for (const e of rows.slice(3)) {
    assert.equal(e.dueMs,60000)
    assert.equal(e.lateMs,241000)
    assert.equal(e.skipped,2)
    assert.equal(e.elapsedMs,301000)
    assert.equal(e.origin,'test')
  }
  assert.ok(!JSON.stringify(rows).includes('private'))
})

test('Bip Max linking requires an open admin window, exact comparison and no existing phone',async()=>{
  const {room,storage,post,key}=await setup(true)
  storage.delete('phone')
  storage.delete('device')
  room.env={}
  assert.ok((await post('admin/setup',{step:'open'})).error)
  room.env={SETUP_PROFILE:'bip-max'}
  const status=()=>post('status',{setup:true})
  assert.equal((await status()).step,'computer')
  const expired=await post('admin/setup',{step:'open'})
  room.setup.until=Date.now()-1
  assert.equal((await status()).step,'computer')
  assert.ok((await post('admin/setup',{step:'approve',id:expired.id})).error)
  const {id}=await post('admin/setup',{step:'open'})
  assert.deepEqual(await post('admin/setup',{step:'poll',id}),{})
  const candidate=await status()
  assert.equal(candidate.code,(await digest(key)).slice(0,12))
  assert.equal(candidate.step,'compare')
  const other=await room.fetch(new Request('https://test/status',{method:'POST',
    headers:{authorization:'Bearer '+'a'.repeat(64)},body:'{"setup":true}'}))
  assert.deepEqual(await other.json(),{step:'other'})
  assert.equal((await post('admin/setup',{step:'poll',id})).code,candidate.code)
  assert.ok((await post('admin/setup',{step:'approve',id,code:'bad'})).error)
  assert.ok((await post('admin/setup',{step:'approve',id:expired.id,code:candidate.code})).error)
  assert.equal(storage.has('phone'),false)
  assert.ok((await post('admin/setup',{step:'approve',id,code:candidate.code})).ok)
  assert.equal(storage.get('phone'),await digest(key))
  assert.equal((await status()).step,'muse')
  assert.ok((await post('admin/phone',{code:'012345abcdef'})).error)
  assert.ok((await post('admin/setup',{step:'open'})).error)
  storage.set('device',{})
  assert.equal((await status()).step,'ready')
  assert.equal((await post('admin/check',{})).setupProfile,'bip-max')
})

test('second Bip link requires admin comparison and preserves the primary and device',async()=>{
  const {room,storage,key,post}=await setup(true)
  const other='2'.repeat(64)
  const before=storage.get('device')
  const invoke=async (token,path='status',data={setup:true})=>{
    const r=await room.fetch(new Request('https://test/'+path,{method:'POST',
      headers:{authorization:'Bearer '+token},body:JSON.stringify(data)}))
    return r.json()
  }
  const add=()=>post('admin/setup',{step:'addCompanion'})
  const approve=(id,code)=>post('admin/setup',{step:'approve',id,code})
  const code=(await digest(other)).slice(0,12)
  room.env={}
  assert.ok((await add()).error)
  room.env={SETUP_PROFILE:'bip-max'}
  assert.equal((await invoke(other)).step,'other')
  assert.ok((await invoke(other,'avatar-event',{action:'cached'})).error)
  const first=await add()
  assert.equal((await invoke(key)).step,'ready')
  assert.equal((await invoke(other)).code,code)
  assert.ok((await approve(first.id,'bad')).error)
  room.setup.until=0
  assert.ok((await approve(first.id,code)).error)
  assert.equal(storage.has('companion'),false)
  const second=await add()
  assert.equal((await invoke(other)).step,'compare')
  assert.equal((await invoke('3'.repeat(64))).step,'other')
  assert.equal((await approve(second.id,code)).ok,true)
  assert.ok((await approve(second.id,code)).error)
  assert.equal((await invoke(other)).step,'ready')
  assert.equal((await invoke(key)).step,'ready')
  assert.ok((await add()).error)
  assert.equal(storage.get('phone'),await digest(key))
  assert.equal(storage.get('companion'),await digest(other))
  assert.equal(storage.get('device'),before)
  assert.equal((await post('admin/check',{})).companion,true)
  assert.equal((await post('admin/setup',{step:'removeCompanion'})).ok,true)
  assert.equal((await invoke(other)).step,'other')
  assert.equal((await invoke(key)).step,'ready')
})

test('recording preflight is phone-bound, single-use and never sends a refresh token',async()=>{
  const {room,storage,post,key}=await setup(true)
  room.env={VAULT:'a'.repeat(64)}
  const device={node_id:'fixture',noise_host:'test',vm_id:'example',api_url_v2:'test',access_token:'example',refresh_token:'private'}
  storage.set('device',await vault(room.env.VAULT,device))
  const calls=[]
  room.engine=async args=>{calls.push(args); return {prepared:true}}
  assert.deepEqual(await post('status',{prepare:1}),{ready:true})
  await room.preparing
  assert.equal(calls.length,1)
  const {ticket}=calls[0]
  assert.equal(ticket.length,64)
  assert.equal(calls[0].prepare,true)
  assert.equal(calls[0].device.refresh_token,undefined)
  assert.equal(calls[0].audio,undefined)
  await post('status',{prepare:1})
  assert.equal(calls.length,1)
  let sent
  room.invoke=async (_,args)=>{sent=args;return {error:'test'}}
  await post('turn',{audio:'abcd',flow:1,quickHead:true,smooth:true,joinHead:true,multi:true,early:true,stream:true,continuous:true,growing:true})
  await room.job.pending
  assert.equal(sent.ticket,ticket)
  assert.equal(sent.flow,1)
  assert.equal(sent.quickHead,true)
  assert.equal(sent.smooth,true)
  assert.equal(sent.joinHead,true)
  assert.equal(room.prepared,null)
})

test('post-Stop lookup belongs to one Active upload and an unchanged pairing',async()=>{
  for (const mode of ['match','different','expired','rotated','bip']) {
    const {room,storage,post}=await setup(true)
    room.env={VAULT:'a'.repeat(64),SETUP_PROFILE:mode==='bip'?'bip-max':'active'}
    const device={node_id:'fixture',noise_host:'test',vm_id:'example',api_url_v2:'test',access_token:'example',refresh_token:'private'}
    storage.set('device',await vault(room.env.VAULT,device))
    const calls=[]
    room.engine=async args=>{calls.push(args);return {prepared:true}}
    await post('status',{prepare:1})
    await room.preparing
    await post('status',{upload:123})
    await room.uploading
    await post('status',{upload:123})
    assert.equal(calls.length,mode==='bip'?1:2)
    if (mode!=='bip') {
      assert.equal(calls[1].ticket,calls[0].ticket)
      assert.equal(calls[1].lease.length,64)
      assert.equal(calls[1].device.refresh_token,undefined)
      assert.equal(calls[1].audio,undefined)
    }
    if (mode==='expired') room.upload.until=0
    if (mode==='rotated') storage.set('device',await vault(room.env.VAULT,device))
    let submitted=0
    room.invoke=async (_,args)=>{
      submitted++
      assert.equal(args.lease,mode==='match'?calls[1].lease:undefined)
      return {error:'test'}
    }
    await post('turn',{audio:'abcd',upload:mode==='different'?124:123,flow:1,multi:true,early:true,stream:true,continuous:true,growing:true})
    await room.job.pending
    assert.equal(room.upload,null)
    assert.equal(submitted,1)
  }
})

test('Active handoffs are bounded, independent of arrival order and tied to a delivered turn', async t=>{
  for (const late of [true,false]) {
    const {room,post}=await withSql(t)
    const seal={bytes:300,crc:7}
    room.invoke=async (_,args,emit)=>{
      emit({part:0,ms:2040,audio:'abcd',growing:true,seal})
      return {part:1,ms:4900,audio:'abcd',growing:true,seal}
    }
    const job=await post('turn',{audio:'input',stream:true,continuous:true,growing:true,early:true,multi:true,smooth:true})
    await room.job.pending
    const rec={...job,totalMs:20000,startMs:0,rx:{batches:10,linkWaitMs:20,maxTransferMs:500,content:'private'}}
    const playback={files:2,switches:1,joined:0,partial:0,maxGapMs:2483,maxWaitMs:2383,maxSwitchMs:100,
      text:'private',edges:[[2040,4900,2383,100,0]]}
    const sample={...job,playback}
    assert.ok((await post('timing',sample)).error)
    await post('result',{...job,part:0})
    await post('result',{...job,part:1})
    assert.ok((await post('timing',{...sample,id:'wrong'})).error)
    for (const edges of [[],[[1,2,-1,0,0]],[[1,2,3,4,'private']],Array(7).fill([1,2,3,4,0])]) {
      assert.equal((await post('timing',{...job,playback:{...playback,edges}})).ok,false)
    }
    for (const m of late?[rec,sample]:[sample,rec]) {
      assert.ok((await post('timing',m)).ok)
      assert.ok((await post('timing',m)).error)
    }
    const row=(await post('admin/metrics',{})).turns[0]
    assert.equal(row.headMs,2040)
    assert.equal(row.secondMs,4900)
    assert.ok(row.secondReadyMs>=row.headReadyMs)
    assert.equal(row.rx.maxTransferMs,500)
    assert.equal(row.playback.maxGapMs,2483)
    assert.deepEqual(row.playback.edges,playback.edges)
    assert.ok(!JSON.stringify(row).includes('private'))
  }
})
