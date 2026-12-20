import {watchPortrait} from '../lib/outfit.js'
import {statusLine} from '../lib/hourly.js'
import * as wireLib from '../lib/audio-wire.js'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createContext,SourceTextModule,SyntheticModule} from 'node:vm'
import {readFileSync} from 'node:fs'

const source=readFileSync(new URL('../app-side/relay.js',import.meta.url),'utf8')
async function exercise({convert,simulate=false,answers=[],latency=0,queueError=false,status=200,timeout=false,background,missing=false,stall=false,states=[],duringWait,extras=false}={}) {
  let last, clock=100000, linked=true
  const checks=[], waits=[], headers=[],events=[],store=new Map()
  const sent=[], downloads=[], lookupTimes=[], timers=new Map()
  const context=createContext({
    Date:{now:()=>clock},
    settings:{settingsStorage:{getItem:k=>k==='voice-v1'?(linked ? 'fake' : null):store.get(k),setItem:(k,value)=>store.set(k,value)}},
    fetch:async({url,body})=>{
      if (url.endsWith('/avatar-event')) { events.push(JSON.parse(body));return {body:{ok:true}} }
      if (!background) return {body:{revision:'b'.repeat(64)}}
      if(url.endsWith('/status')) return {body:{ready:true}}
      assert.ok(url.endsWith('/avatar'))
      checks.push(JSON.parse(body))
      if(!checks.at(-1).motion) {
        lookupTimes.push(clock-100000)
        clock+=latency
        if (answers.length) return {body:await answers.shift()}
      }
      if (extras && checks[checks.length-1].extra)
        return {body:{revision:'d'.repeat(64),edge:224,motion:true,extra:true,mask:5}}
      return {body:checks[checks.length-1].motion ?
        {revision:missing ? null : 'c'.repeat(64),edge:224,motion:true} :
        {revision:'b'.repeat(64),edge:224,...(checks.at(-1).preview ? {preview:'f'.repeat(64)} : {}),...(extras?{extra:'d'.repeat(64)}:{})}}
    },
    network:{downloader:{downloadFile(args) {
      const task={}
      downloads.push(args.filePath)
      headers.push(args.headers['X-Muse-Revision'])
      setImmediate(()=>task.onSuccess({statusCode:status,filePath:args.filePath}))
      return task
    }}},
    image:convert ? {convert} : undefined,
    transferFile:{getOutbox(){
      if (queueError) throw Error('private failure')
      return {enqueueFile(path,options){
        sent.push({path,options})
        const outcome=states[sent.length-1]
        if (outcome==='throw') return {on(){throw Error('private failure')}}
        if (outcome==='immediate') return {readyState:'error',on(){}}
        if (outcome) {
          let change
          return {readyState:'queued',on(name,fn){
            if (name==='change') change=fn
            if (name==='progress') {
              fn({data:{loadedSize:7,fileSize:20}})
              change({data:{readyState:outcome}})
              fn({data:{loadedSize:18,fileSize:20}})
              change({data:{readyState:'transferred'}})
            }
          }}
        }
        if (stall && sent.length===1) return {readyState:'queued',on(name,fn){
          if (name==='progress') fn({data:{loadedSize:5,fileSize:20}})
        },cancel(){sent[0].cancelled=true}}
        return {readyState:'transferred',on(){}}
      }}
    }},
    setTimeout:(fn,ms)=>{
      if (simulate) {
        const token={}
        timers.set(token,{fn,due:clock+ms})
        return token
      }
      if (ms!==5000 && ms!==15000) return setTimeout(fn,timeout && ms===45000 ? 1 : ms)
      waits.push(ms)
      if (duringWait==='unlink') linked=false
      if (duringWait==='suspend') clock+=46000
      return setTimeout(fn,1)
    },clearTimeout:id=>simulate ? timers.delete(id) : clearTimeout(id)
  })
  const mod=new SourceTextModule(source,{context})
  await mod.link(async spec=>{
    if (spec.includes('audio-wire')) return new SyntheticModule(Object.keys(wireLib),function(){
      for (const k in wireLib) this.setExport(k,wireLib[k])
    },{context})
    if (spec.includes('endpoint-config')) return new SyntheticModule(['destination','remember','phoneStorage'],function(){
      this.setExport('destination',()=>({url:'https://example.invalid',key:'voice-v1'}))
      this.setExport('phoneStorage',()=>context.settings.settingsStorage)
      this.setExport('remember',(storage,route,key)=>storage.setItem(route.key,key))
    },{context})
    return new SyntheticModule(['MAX_QUESTION'],function(){this.setExport('MAX_QUESTION',10000)},{context})
  })
  await mod.evaluate()
  const relay=mod.namespace.relay
  if (background) {
    const run=async at=>{
      await relay({op:'hourly',at,...background})
      return relay({op:'hourlyStatus'})
    }
    const fire=async (late=0)=>{
      assert.equal(timers.size,1)
      const [key,timer]=timers.entries().next().value
      timers.delete(key)
      clock=timer.due+late
      await timer.fn()
      return relay({op:'hourlyStatus'})
    }
    return {run,sent,downloads,checks,relay,headers,waits,events,store,advance:n=>{clock+=n},
      lookupTimes,fire,timers,unlink:()=>{linked=false}}
  }
  await relay({op:'avatar',slot:1,revision:''})
  for(let i=0;i<100;i++) {
    await new Promise(resolve=>setTimeout(resolve,2))
    const response=await relay({op:'avatarStatus'})
    assert.ok(!JSON.stringify(response).includes('private'))
    if (!['checking','download','convert','metadata','outbox','transfer','retry'].includes(response.stage))
      return {stage:response.stage,sent,downloads}
  }
  assert.fail('Avatar job did not settle')
}

test('retry a rejected separate conversion once using a fresh in-place download',async()=>{
  const attempts=[]
  const {sent,downloads,stage}=await exercise({convert:async args=>{
    attempts.push(args)
    if (args.filePath!==args.targetFilePath) throw Error('private failure')
    return {...args,options:{size:123}}
  }})
  assert.equal(stage,'sent')
  assert.deepEqual(downloads,['data://download/source-176-1.png','data://download/muse-176-1.png'])
  assert.equal(attempts.length,2)
  assert.equal(sent.length,1)
  assert.equal(sent[0].path,'data://download/muse-176-1.png')
  assert.equal(sent[0].options.size,123)
})

test('distinguish image, queue, size and HTTP failures without exposing native errors',async()=>{
  for(const [expected,scenario] of [
    ['noConverter',{}],
    ['downloadError',{status:403}],
    ['convertError',{convert:async()=>{throw Error('private failure')}}],
    ['outboxError',{queueError:true,convert:async()=>({size:111})}],
    ['size',{convert:async()=>({options:{size:1660000}})}],
    ['badPath',{convert:async()=>({targetFilePath:'data://download/muse-0.png'})}],
    ['convertTimeout',{timeout:true,convert:()=>new Promise(()=>{})}]
  ]) {
    const {stage,sent,downloads}=await exercise(scenario)
    assert.equal(stage,expected)
    assert.equal(sent.length,0)
    assert.equal(downloads.length,expected==='convertError'?2:1)
  }
})

test('hourly queues a changed outfit and matching poses once in the inactive slot',async()=>{
  const revision='a'.repeat(64)
  const d=await exercise({background:{slot:0,revision,poses:true},convert:async()=>({size:20})})
  assert.equal((await d.run(120000)).stage,'sent')
  assert.equal(d.sent.length,2)
  assert.equal(d.sent[0].options.base,revision)
  assert.equal(d.sent[0].options.slot,1)
  assert.equal(d.sent[1].options.type,'motion')
  assert.equal(d.sent[1].options.parent,d.sent[0].options.revision)
  assert.equal(d.sent[1].options.slot,1)
  assert.equal((await d.run(3720000)).stage,'queued')
  assert.equal(d.downloads.length,2)
})

test('hourly retries just missing poses and handles an unpublished pair',async()=>{
  const convert=async()=>({size:20})
  const d=await exercise({background:{slot:0,revision:'b'.repeat(64),poses:false},convert})
  assert.equal((await d.run(120000)).stage,'sent')
  assert.equal(d.sent.length,1)
  assert.equal(d.sent[0].options.type,'motion')
  assert.equal(d.sent[0].options.slot,0)
  const partial=await exercise({background:{slot:0,revision:'a'.repeat(64),poses:true},convert,missing:true})
  assert.equal((await partial.run(120000)).stage,'partial')
  assert.equal(partial.sent.length,1)
  const error=await exercise({background:{slot:1,revision:'a'.repeat(64),poses:true},convert,status:503})
  assert.equal((await error.run(120000)).stage,'downloadError')
  assert.equal(error.sent.length,0)
})

test('hourly never guesses a write slot with a missing baseline',async()=>{
  const d=await exercise({background:{slot:-1,revision:'',poses:false}})
  assert.equal((await d.run(1000)).stage,'empty')
  assert.equal(d.checks.length,0)
  assert.equal(d.sent.length,0)
})

test('foreground recovers from suspended background transfer and ignores delayed failure',async()=>{
  const background={slot:0,revision:'a'.repeat(64),poses:true}
  const d=await exercise({background,convert:async()=>({size:20}),stall:true})
  const first=d.run(120000)
  for(let i=0;i<40 && !d.sent.length;i++) await new Promise(resolve=>setTimeout(resolve,2))
  const state=await d.relay({op:'hourlyStatus'})
  assert.equal(state.stage,'transfer')
  assert.equal(state.percent,25)
  const open={op:'avatar',slot:1,revision:background.revision}
  assert.equal((await d.relay(open)).stage,'background')
  assert.ok(!d.sent[0].cancelled)
  d.advance(46000)
  assert.equal((await d.relay(open)).stage,'background')
  assert.equal((await first).stage,'stalled')
  assert.equal(d.sent[0].cancelled,true)
  assert.equal((await d.relay(open)).stage,'checking')
  for(let i=0;i<40 && d.sent.length<2;i++) await new Promise(resolve=>setTimeout(resolve,2))
  assert.equal((await d.relay({op:'avatarStatus'})).stage,'sent')
  assert.equal(d.sent[1].options.slot,1)
})

test('manual background test transfers the existing outfit and ordinary wakes skip it',async()=>{
  const background={slot:1,revision:'b'.repeat(64),poses:true}
  const d=await exercise({background,convert:async()=>({size:20})})
  assert.equal((await d.run(120000)).stage,'current')
  assert.equal(d.downloads.length,0)
  background.test=true
  assert.equal((await d.run(180000)).stage,'sent')
  assert.deepEqual(d.sent.map(f=>f.options.slot),[0,0])
  assert.equal(d.sent[1].options.parent,background.revision)
})

test('reopening with old revision releases a queued receipt so a later wake can retry',async()=>{
  const background={slot:1,revision:'a'.repeat(64),poses:true}
  const d=await exercise({background,convert:async()=>({size:20})})
  assert.equal((await d.run(120000)).stage,'sent')
  assert.equal((await d.run(3720000)).stage,'queued')
  assert.equal(d.checks.length,3)
  await d.relay({op:'avatar',slot:0,revision:background.revision})
  for(let i=0;i<40 && d.sent.length<3;i++) await new Promise(resolve=>setTimeout(resolve,2))
  assert.equal((await d.run(7320000)).stage,'sent')
  assert.equal(d.sent.length,5)
})

test('a terminal file error retries just the failed sheet with unchanged metadata',async()=>{
  const background={slot:0,revision:'a'.repeat(64),poses:true}
  for (const states of [['error'],['immediate'],[null,'error']]) {
    let converts=0
    const d=await exercise({background,states,convert:async()=>{converts++;return {size:20}}})
    assert.equal((await d.run(120000)).stage,'sent')
    assert.equal(d.sent.length,3)
    const index=states.length-1
    assert.deepEqual(d.sent[index],d.sent[index+1])
    assert.equal(d.checks.length,2)
    assert.equal(d.downloads.length,2)
    assert.equal(converts,2)
    assert.equal((await d.run(3720000)).stage,'queued')
    assert.equal(d.sent.length,3)
  }
  const d=await exercise({states:['error'],convert:async()=>({size:20})})
  assert.equal(d.stage,'sent')
  assert.equal(d.sent.length,2)
  assert.equal(d.downloads.length,1)
})

test('retry stops after two errors and never resends an ambiguous or cancelled file',async()=>{
  const background={slot:0,revision:'a'.repeat(64),poses:true}
  for (const [states,stage,count,percent] of [
    [['error','error'],'failedFile',2,35],
    [['canceled'],'cancelled',1,35],
    [['throw'],'failedFile',1,undefined],
    [[null,'error','error'],'partial',3,35]
  ]) {
    const d=await exercise({background,states,convert:async()=>({size:20})})
    const result=await d.run(120000)
    assert.equal(result.stage,stage)
    assert.equal(result.percent,percent)
    assert.equal(d.sent.length,count)
  }
})

test('suspension and unlinking during the retry delay block a stale resend',async()=>{
  for (const duringWait of ['unlink','suspend']) {
    const d=await exercise({background:{slot:0,revision:'a'.repeat(64),poses:true},
      states:['error'],duringWait,convert:async()=>({size:20})})
    assert.equal((await d.run(120000)).stage,duringWait==='unlink'?'busy':'stalled')
    assert.equal(d.sent.length,1)
  }
})

test('hourly delivers the third sheet separately and skips a current reaction set',async()=>{
  const background={slot:0,revision:'a'.repeat(64),poses:true,extras:true}
  const d=await exercise({background,extras:true,convert:async()=>({size:20})})
  assert.equal((await d.run(120000)).stage,'sent')
  assert.deepEqual(d.sent.map(f=>f.options.type),['muse','motion','extra'])
  assert.equal(d.sent[2].options.mask,5)
  assert.equal(d.sent[2].options.parent,d.sent[0].options.revision)
  assert.equal(d.sent[2].path,'data://download/muse-extra-224-1.png')
  background.revision=d.sent[0].options.revision
  background.slot=1
  background.extraRevision=d.sent[2].options.revision
  assert.equal((await d.run(3720000)).stage,'current')
  assert.equal(d.sent.length,3)
  background.extraRevision=''
  assert.equal((await d.run(7320000)).stage,'sent')
  assert.equal(d.sent.length,4)
  assert.equal(d.sent[3].options.type,'extra')
})

test('hourly sends the still first, then full, poses and reactions with independent file names',async()=>{
  const background={slot:0,revision:'a'.repeat(64),poses:true,extras:true,preview:true}
  const d=await exercise({background,extras:true,convert:async()=>({size:20})})
  assert.equal((await d.run(120000)).stage,'sent')
  assert.deepEqual(d.sent.map(f=>f.options.type),['preview','muse','motion','extra'])
  assert.equal(d.sent[0].path,'data://download/muse-still-224-1.png')
  assert.equal(d.sent[0].options.revision,d.sent[1].options.revision)
  assert.equal(d.sent[0].options.base,background.revision)
  assert.deepEqual(d.headers,['f','b','c','d'].map(k=>k.repeat(64)))
  assert.equal((await d.run(3720000)).stage,'queued')
  assert.equal(d.sent.length,4)
  const same={...background,revision:'b'.repeat(64),extras:false}
  for (const upgrade of [true,false]) {
    const next=await exercise({background:{...same,upgrade},convert:async()=>({size:20})})
    assert.equal((await next.run(1)).stage,upgrade?'sent':'current')
    assert.equal(next.sent.length,upgrade?2:0)
    assert.equal(next.checks[0].preview,true)
  }
})

test('preview survives three full file errors and retry waits are bounded',async()=>{
  const background={slot:1,revision:'a'.repeat(64),poses:true,preview:true}
  const run=states=>exercise({background,states,convert:async()=>({size:20})})
  const d=await run([null,'error','immediate','error'])
  const r=await d.run(1)
  assert.equal(r.stage,'failedFile')
  assert.equal(r.part,'muse')
  assert.equal(r.attempt,3)
  assert.equal(r.still,true)
  assert.equal(r.percent,35)
  assert.deepEqual(d.waits,[5000,15000])
  assert.equal(d.downloads.length,2)
  assert.equal((await d.run(3600001)).stage,'sent')
  const uncertain=await run(['throw'])
  assert.equal((await uncertain.run(1)).stage,'listener')
  assert.equal(uncertain.sent.length,1)
  const stopped=await run(['canceled'])
  assert.equal((await stopped.run(1)).stage,'cancelled')
  assert.equal(stopped.sent.length,1)
  const failed=await run(['error','error','error'])
  assert.equal((await failed.run(1)).stage,'sent')
  assert.equal(failed.sent[3].options.type,'muse')
})

test('failed pose transfer preserves diagnostics while independent reactions still arrive',async()=>{
  const background={slot:0,revision:'a'.repeat(64),poses:true,extras:true,preview:true}
  const d=await exercise({background,extras:true,convert:async()=>({size:20}),
    states:[null,null,'error','error','error']})
  const r=await d.run(1)
  assert.equal(r.part,'motion')
  assert.equal(r.stage,'failedFile')
  assert.equal(r.percent,35)
  assert.equal(r.attempt,3)
  assert.equal(d.sent.at(-1).options.type,'extra')
})

const wake={stillOnly:true,slot:0,revision:'a'.repeat(64),preview:true,extras:true,screen:'off'}
async function openAfterWake(d,opts={}) {
  await d.relay({op:'avatar',slot:1,revision:wake.revision,...opts})
  for (let n=0;n<100;n++) {
    await new Promise(r=>setTimeout(r,2))
    const state=await d.relay({op:'avatarStatus'})
    if (state.stage==='sent') return
  }
  assert.fail('foreground transfer not completed')
}

test('0.5.7 off-screen wake only sends a still, validates and reuses the staged full file on launch',async()=>{
  const d=await exercise({background:wake,extras:true,convert:async()=>({size:20})})
  const result=await d.run(1)
  assert.equal(result.stage,'previewSent')
  assert.equal(result.cache,'cached')
  assert.equal(d.checks[0].origin,'hourly')
  assert.equal(d.checks[0].screen,'off')
  assert.deepEqual(d.sent.map(x=>x.options.type),['preview'])
  assert.equal(d.downloads.length,2)
  assert.equal((await d.run(3600001)).stage,'previewQueued')
  assert.equal(d.sent.length,1)
  await openAfterWake(d,{slot:0,upgrade:'b'.repeat(64),revision:''})
  assert.equal(d.checks.at(-1).origin,'foreground')
  assert.equal(d.sent.at(-1).options.type,'muse')
  assert.equal(d.sent.at(-1).options.slot,1)
  assert.equal(d.downloads.length,2)
  assert.ok(d.events.some(e=>e.action==='cacheHit' && e.origin==='foreground'))
  assert.ok(!JSON.stringify(d.events).includes('b'.repeat(64)))
})

test('three preview failures preserve the still error and full cache, no background animation reaches BLE',async()=>{
  const d=await exercise({background:{...wake,test:true},states:['error','error','error'],convert:async()=>({size:20})})
  const r=await d.run(1)
  assert.equal(d.checks[0].origin,'test')
  assert.equal(r.stage,'failedFile')
  assert.equal(r.part,'preview')
  assert.equal(r.attempt,3)
  assert.equal(r.cache,'cached')
  assert.deepEqual(d.sent.map(x=>x.options.type),['preview','preview','preview'])
  await openAfterWake(d)
  assert.equal(d.sent.at(-1).options.type,'muse')
  assert.equal(d.downloads.length,2)
})

test('a missing cached file retries fresh once, unrelated revision and expired metadata are never reused',async()=>{
  for (const kind of ['missing','other','expired']) {
    const d=await exercise({background:wake,states:kind==='missing'?[null,'immediate']:[],convert:async()=>({size:20})})
    await d.run(1)
    if (kind==='expired') d.advance(86400001)
    if (kind==='other') {
      const k='muse-native-v1-muse-224-1.png'
      d.store.set(k,JSON.stringify({...JSON.parse(d.store.get(k)),asset:'e'.repeat(64)}))
    }
    await openAfterWake(d)
    assert.equal(d.downloads.length,3)
    assert.equal(d.sent.length,kind==='missing'?3:2)
  }
})

const prefetch={...wake,prefetch:true}
const prepare=options=>exercise({background:prefetch,extras:true,convert:async()=>({size:20}),...options})
const flush=()=>new Promise(r=>setTimeout(r,3))

for (const early of [false,true]) test('whole set delivered on launch, provisional preview '+early,async()=>{
  const d=await prepare()
  const result=await d.run(1)
  assert.equal(statusLine(null,result,61000),'Cached 4/4 1m ago')
  assert.deepEqual(d.headers,['f','b','c','d'].map(c=>c.repeat(64)))
  assert.equal(d.sent.length,0)
  assert.equal((await d.run(3600001)).count,4)
  assert.equal(d.checks.length,4,'second alarm only needs one authenticated lookup')
  assert.equal(d.downloads.length,4)
  assert.equal(d.sent.length,0)
  if (!early) d.store.delete('muse-still-hint-v1')
  const seen=[],requests=[],receipts=[],queue=[]
  let tick,now=1000,receive,meta={slot:0,revision:wake.revision,path:'muse-224-0.png',size:20,edge:224}
  const close=watchPortrait({quick:true,now:()=>now,idle:()=>true,size:()=>20,
    read:()=>JSON.stringify(meta),write:(_,value)=>{meta=JSON.parse(value)},
    listen:fn=>{receive=fn},unlisten(){},every:fn=>{tick=fn;return 1},cancel(){},
    next:()=>queue.shift(),display:(path,edge,still)=>{seen.push(still?'still':'idle');return edge},
    motion:()=>{seen.push('motion');return true},extra:()=>{seen.push('extra');return true},
    receipt:(part,action)=>receipts.push(part+' '+action),
    request:msg=>{requests.push(msg);return d.relay(msg)}})
  const arrive=async n=>{
    for(let i=0;i<50 && !d.sent[n];i++) await flush()
    const file=d.sent[n]
    assert.ok(file,'expected file '+n)
    queue.push({filePath:file.path,params:file.options,readyState:'transferred'})
    receive()
  }
  await arrive(0)
  assert.equal(meta.preview,early ? undefined : true)
  assert.equal(meta.revision,early ? wake.revision : 'b'.repeat(64))
  assert.equal(d.sent[0].options.instant,early ? '1000' : undefined)
  now+=5000
  tick()
  await flush()
  assert.equal(requests.at(-1).op,'avatarStatus','follow the existing animation job')
  await arrive(1)
  assert.equal(meta.revision,'b'.repeat(64))
  assert.equal(meta.preview,undefined)
  for (const n of [2,3]) {now+=5000;tick();await arrive(n)}
  assert.deepEqual(seen,['idle','still','idle','motion','extra'])
  assert.deepEqual(receipts,['preview installed','muse installed','motion installed','extra installed'])
  assert.equal(d.downloads.length,4)
  assert.equal(d.sent.length,4)
  assert.equal(d.sent[0].options.base,wake.revision)
  assert.ok(d.sent.every(f=>f.options.slot===1))
  assert.ok(d.events.filter(e=>e.action==='sending').every(e=>e.origin==='foreground'))
  close()
})

test('0.5.8 skips an expired, stale or missing preview and recovers after explicit preview errors',async()=>{
  for(const kind of ['expired','stale','gone','none']) {
    const d=await prepare({states:kind==='gone'?['immediate']:[]})
    await d.run(1)
    const k='muse-native-v1-muse-still-224-1.png'
    const entry=JSON.parse(d.store.get(k))
    if(kind==='none') d.store.delete(k)
    if(kind==='expired') d.store.set(k,JSON.stringify({...entry,at:entry.at-86400000}))
    if(kind==='stale') d.store.set(k,JSON.stringify({...entry,asset:'9'.repeat(64)}))
    await openAfterWake(d,{quickPreview:true})
    assert.deepEqual(d.sent.map(s=>s.options.type),kind==='gone'?['preview','muse']:['muse'])
    assert.equal(d.downloads.length,4)
  }
})

test('0.5.8 independent pose preparation, unchanged outfit, manual wake and expired cache',async()=>{
  const partial=await prepare({missing:true})
  assert.equal((await partial.run(1)).count,3)
  assert.ok(partial.store.has('muse-native-v1-muse-extra-224-1.png'))
  const current={...prefetch,poses:true,revision:'b'.repeat(64),extraRevision:'d'.repeat(64)}
  const d=await prepare({background:current})
  assert.equal((await d.run(1)).stage,'current')
  assert.equal(d.downloads.length,0)
  current.test=true
  assert.equal((await d.run(2)).count,4)
  assert.ok(d.downloads.every(path=>path.endsWith('-0.png')))
  d.advance(86400001)
  assert.equal((await d.run(3)).count,4)
  assert.equal(d.downloads.length,8)
  assert.equal(d.sent.length,0)
})

test('foreground takes priority between background conversions',async()=>{
  let release
  const d=await prepare({convert:()=>new Promise(resolve=>{release=()=>resolve({size:20})})})
  const run=d.run(1)
  for(let i=0;i<30 && !release;i++) await flush()
  assert.equal((await d.relay({op:'avatar',slot:1,revision:wake.revision})).stage,'background')
  release()
  assert.equal((await run).count,1)
  assert.equal(d.downloads.length,1)
  assert.equal(d.sent.length,0)
})

test('a newly seen outfit without an hourly cache starts the regular download directly',async()=>{
  const d=await prepare()
  await openAfterWake(d,{quickPreview:true})
  assert.equal(d.checks[0].origin,'foreground')
  assert.equal(d.checks[0].preview,undefined)
  assert.deepEqual(d.headers,['b'.repeat(64)])
  assert.deepEqual(d.sent.map(f=>f.options.type),['muse'])
})

test('an interrupted manual check leaves the on-watch outfit and cached still usable',async()=>{
  const d=await prepare({background:{...prefetch,test:true},convert:async args=>{
    if (args.targetFilePath.includes('muse-224-')) throw Error('conversion interrupted')
    return {size:20}
  }})
  const r=await d.run(1)
  assert.equal(r.count,3)
  assert.equal(r.total,4)
  assert.equal(d.sent.length,0)
  assert.ok(d.store.has('muse-native-v1-muse-still-224-1.png'))
  assert.ok(d.store.has('muse-native-v1-muse-motion-224-1.png'))
  assert.ok(d.store.has('muse-native-v1-muse-extra-224-1.png'))
})

const notReady={revision:null,edge:224}
const delayed=(n,options={})=>prepare({simulate:true,answers:Array(n).fill(notReady),...options})

test('0.5.9 pending outfit uses absolute minute offsets despite lookup time, then stops',async()=>{
  const d=await delayed(5,{latency:3700})
  assert.equal((await d.run(1)).stage,'pending')
  for(let i=1;i<=4;i++){
    const row=await d.fire()
    assert.equal(row.retries,i)
    assert.equal(row.stage,'pending')
    assert.equal(row.at,1)
  }
  assert.equal(d.timers.size,0)
  assert.deepEqual(d.lookupTimes,[0,60000,180000,300000,600000])
  assert.deepEqual(d.events.filter(e=>e.action==='retry').map(e=>e.elapsedMs),d.lookupTimes.slice(1))
  assert.deepEqual(d.checks.map(x=>x.screen),['off','unknown','unknown','unknown','unknown'])
  assert.ok(d.checks.every(x=>x.origin==='hourly'))
  assert.equal(d.sent.length,0)
  assert.equal(d.downloads.length,0)
  assert.equal(statusLine(null,await d.relay({op:'hourlyStatus'}),610001),'Pending 4/4 10m ago')
  assert.equal((await d.run(3600001)).count,4)
})

test('manual testing caches all four files at the first ready response and never sends over BLE',async()=>{
  for (let n=1;n<=4;n++) {
    const d=await delayed(n,{background:{...prefetch,test:true}})
    await d.run(1)
    let row
    for(let i=0;i<n;i++) row=await d.fire()
    assert.equal(row.count,4)
    assert.equal(row.retries,n)
    assert.equal(d.timers.size,0)
    assert.equal(d.downloads.length,4)
    assert.equal(d.sent.length,0)
    assert.ok(d.checks.every(x=>x.origin==='test'))
    assert.equal(d.lookupTimes.length,n+1)
  }
})

test('foreground, voice, new alarm, duplicate wake and unlinking cannot revive old retries',async()=>{
  for (const action of ['avatar','preflight','new','unlink']) {
    const d=await delayed(1)
    await d.run(1)
    const stale=Array.from(d.timers.values())[0].fn
    await d.run(1)
    assert.equal(d.timers.size,1)
    if(action==='avatar') await openAfterWake(d,{quickPreview:true})
    if(action==='preflight') await d.relay({op:'preflight'})
    if(action==='new') assert.equal((await d.run(1001)).count,4)
    if(action==='unlink') { d.unlink(); await d.fire() }
    assert.equal(d.timers.size,0)
    const before=d.checks.length
    await stale()
    assert.equal(d.checks.length,before)
    assert.equal(d.events.filter(e=>e.action==='retry').length,0)
  }
})

test('late timer catches up once and retains the ten-minute slot anchored to the first lookup',async()=>{
  const d=await delayed(2,{background:{...prefetch,test:true}})
  await d.run(1)
  await d.fire(241000)
  assert.deepEqual(d.lookupTimes,[0,301000])
  assert.equal(d.timers.size,1)
  const state=await d.fire(561)
  assert.deepEqual(d.lookupTimes,[0,301000,600561])
  assert.equal(state.count,4)
  assert.equal(state.retries,2)
  assert.equal(d.timers.size,0)
  const log=d.events.filter(e=>e.action.startsWith('timer'))
  assert.deepEqual(log.map(e=>[e.action,e.dueMs,e.elapsedMs,e.lateMs,e.skipped]),[
    ['timerSet',60000,0,undefined,undefined],
    ['timerFired',60000,301000,241000,2],
    ['timerSet',600000,301000,undefined,undefined],
    ['timerFired',600000,600561,561,0]])
  assert.ok(log.every(e=>e.origin==='test' && e.screen==='unknown'))
})

test('late delivery of the first pending result triggers one immediate catch-up',async()=>{
  const d=await delayed(1,{latency:301000})
  await d.run(1)
  await d.fire()
  assert.deepEqual(d.lookupTimes,[0,301000])
  assert.equal(d.events.find(e=>e.action==='timerSet').elapsedMs,301000)
  assert.equal(d.events.find(e=>e.action==='timerFired').skipped,2)
  assert.equal(d.timers.size,0)
})

test('an overdue timer never issues a burst near another deadline or after the final grace period',async()=>{
  for (const [age,due,skipped] of [[91000,180000,0],[149999,180000,0],[150000,300000,1],
      [299000,600000,2],[600561,0,3],[630000,0,3],[630001,0,4]]) {
    const d=await delayed(5)
    await d.run(1)
    await d.fire(age-60000)
    const expired=age>630000
    assert.deepEqual(d.lookupTimes,expired?[0]:[0,age])
    const log=d.events.find(e=>e.action===(expired?'timerExpired':'timerFired'))
    assert.equal(log.skipped,skipped)
    assert.equal(log.lateMs,age-60000)
    assert.equal(d.timers.size,due?1:0)
    if (due) {
      await d.fire()
      assert.equal(d.lookupTimes.at(-1),due)
    }
  }
})

test('expired responses and cancelled timers leave no follow-up lookup',async()=>{
  const expired=await delayed(1,{latency:630001})
  await expired.run(1)
  assert.equal(expired.timers.size,0)
  assert.equal(expired.events.find(e=>e.action==='timerExpired').skipped,4)
  const d=await delayed(1)
  await d.run(1)
  const stale=[...d.timers.values()][0]
  d.advance(40000)
  await d.relay({op:'preflight'})
  await stale.fn()
  assert.equal(d.events.find(e=>e.action==='timerCancelled').elapsedMs,40000)
  assert.equal(d.events.some(e=>e.action==='timerFired'),false)
  assert.deepEqual(d.lookupTimes,[0])
})

test('only an explicit pending primary outfit arms retries',async()=>{
  for (const answers of [[{error:'Access denied'}],[{error:'Busy'}],[{edge:224,revision:'bad'}],[]]){
    const d=await delayed(0,{answers,missing:true})
    await d.run(1)
    assert.equal(d.timers.size,0)
  }
  const d=await delayed(1,{background:{...prefetch,revision:'b'.repeat(64),poses:true,extraRevision:'d'.repeat(64)}})
  await d.run(1)
  assert.equal((await d.fire()).stage,'current')
  assert.equal(d.timers.size,0)
  assert.equal(d.downloads.length,0)
})

const launch={op:'avatar',slot:1,revision:wake.revision,quickPreview:true,instant:12345}
const preparedId='b'.repeat(64)
const same={revision:preparedId,preview:'f'.repeat(64),edge:224}

test('0.5.10 starts BLE during the lookup and waits for both before sending the animation',async()=>{
  let release
  const answers=[]
  const d=await prepare({answers})
  await d.run(1)
  answers.push(new Promise(resolve=>{release=resolve}))
  await d.relay(launch)
  await flush()
  assert.equal(d.checks.at(-1).origin,'foreground')
  assert.equal(d.sent.length,1)
  assert.equal(d.sent[0].options.instant,'12345')
  assert.equal(d.sent[0].options.type,'preview')
  assert.equal((await d.relay({op:'avatarStatus'})).stage,'checking')
  d.advance(4100)
  release(same)
  await flush()
  assert.deepEqual(d.sent.map(x=>x.options.type),['preview','muse'])
  assert.deepEqual(d.events.filter(e=>e.action==='sending').map(e=>e.elapsedMs),[0,4100])
  assert.equal(d.downloads.length,4)
  assert.equal(d.store.get('muse-still-hint-v1'),'')
})

test('early preview followed by a newer outfit only sends the newly confirmed animation',async()=>{
  const answers=[]
  const d=await prepare({answers})
  await d.run(1)
  answers.push({...same,revision:'8'.repeat(64),preview:'9'.repeat(64)})
  await openAfterWake(d,launch)
  assert.deepEqual(d.sent.map(x=>x.options.revision),[preparedId,'8'.repeat(64)])
  assert.equal(d.headers.at(-1),'8'.repeat(64))
  assert.equal(d.headers.length,5)
})

test('skip speculative delivery on expired, wrong or incomplete cache hints',async()=>{
  for (const reason of ['age','clock','baseline','parent','asset','missing','slot','legacy']) {
    const d=await prepare()
    await d.run(1)
    const msg={...launch}
    const k='muse-native-v1-muse-still-224-1.png'
    const file=JSON.parse(d.store.get(k))
    if (reason==='age') d.advance(3600000)
    if (reason==='clock') d.advance(-1)
    if (reason==='baseline') msg.revision='0'.repeat(64)
    if (reason==='slot') msg.slot=0
    if (reason==='legacy') delete msg.instant
    if (reason==='missing') d.store.delete(k)
    if (reason==='parent' || reason==='asset') d.store.set(k,JSON.stringify({...file,[reason]:'3'.repeat(64)}))
    await openAfterWake(d,msg)
    assert.ok(d.sent.every(x=>!x.options.instant),reason)
    assert.equal(d.sent.at(-1).options.type,'muse')
  }
})

test('a preview transfer error still allows the authenticated idle file through',async()=>{
  const d=await prepare({states:['immediate']})
  await d.run(1)
  await openAfterWake(d,launch)
  assert.deepEqual(d.sent.map(x=>x.options.type),['preview','muse'])
  assert.equal(d.downloads.length,4)
})

test('a fast lookup cannot overlap a stalled preview or start a second transfer after unlink',async()=>{
  const d=await prepare({stall:true,simulate:true})
  await d.run(1)
  await d.relay(launch)
  await flush()
  assert.equal(d.sent.length,1)
  assert.equal(d.sent[0].options.type,'preview')
  d.unlink()
  await d.fire()
  await flush()
  assert.equal(d.sent.length,1)
  assert.ok(d.sent[0].cancelled)
})

test('temporary preview rolls back on failed or changed lookup and rejects delayed copies',async()=>{
  for(const stage of ['current','pending','checkingError','transfer','upgrading']) {
    let receive, tick, file, now=12345
    const shown=[],receipts=[], palettes=[]
    const saved={slot:0,revision:wake.revision,path:'muse-224-0.png',size:20,edge:224,palette:'123456789abc',
      motion:{slot:0,revision:'e'.repeat(64),parent:wake.revision,path:'muse-motion-224-0.png',size:20,edge:224}}
    let meta=JSON.stringify(saved)
    const close=watchPortrait({quick:true,now:()=>now,idle:()=>true,size:()=>20,
      read:()=>meta,write:(_,value)=>{meta=value},palette:p=>palettes.push(p),
      listen:fn=>{receive=fn},unlisten(){},every:fn=>{tick=fn;return 1},cancel(){},
      next:()=>{const item=file;file=null;return item},
      display:(path,edge,still)=>{shown.push(still?'still':'idle');return edge},
      motion:()=>{shown.push('motion');return true},receipt:(_,action)=>receipts.push(action),
      request:async msg=>msg.op==='avatar'?{stage:'checking'}:
        stage==='upgrading'?{stage:'transfer',revision:'8'.repeat(64),keepPreview:preparedId}:
        {stage,revision:stage==='transfer'?'8'.repeat(64):stage==='current'?wake.revision:undefined}})
    const send=instant=>{
      file={filePath:'muse-still-224-1.png',readyState:'transferred',
        params:{type:'preview',slot:1,edge:224,size:20,quick:1,instant,revision:preparedId,base:wake.revision,palette:'111111111111'}}
      receive()
    }
    await flush()
    send('12344')
    send('12345')
    assert.deepEqual(shown,['idle','motion','still'])
    assert.equal(meta,JSON.stringify(saved))
    now+=5000
    tick()
    await flush()
    send('12345')
    if (stage==='upgrading') {
      assert.deepEqual(shown,['idle','motion','still'])
      assert.equal(palettes.at(-1),'111111111111')
    } else {
      assert.deepEqual(shown,['idle','motion','still','idle','motion'])
      assert.equal(palettes.at(-1),saved.palette)
    }
    assert.deepEqual(receipts,['rejected','installed','rejected'])
    assert.equal(meta,JSON.stringify(saved))
    close()
  }
})

const completeProfile={...same,outfit:'6'.repeat(64),breathing:false,motionMask:3,extraMask:7,
  motionRevision:'c'.repeat(64),extra:'d'.repeat(64)}
const breathingProfile={...completeProfile,breathing:true,motionMask:0,extraMask:0,extra:undefined}
const laterProfile={...completeProfile,revision:'8'.repeat(64),preview:'9'.repeat(64)}
const actions=d=>d.events.map(e=>e.action)

test('0.5.11 breathing preview survives a real animation upgrade and all poses finish on retries',async()=>{
  const partial={...laterProfile,motionMask:1,extraMask:0,extra:undefined}
  const d=await prepare({simulate:true,answers:[breathingProfile,partial,laterProfile,laterProfile]})
  assert.equal((await d.run(1)).count,2)
  assert.equal(d.checks[0].outfitInfo,true)
  for (const action of ['waitIdle','waitMotion','waitExtra','hintSaved']) assert.ok(actions(d).includes(action))
  assert.equal((await d.fire()).count,3)
  assert.equal((await d.fire()).count,4)
  assert.deepEqual(d.lookupTimes,[0,60000,180000])
  assert.equal(d.timers.size,0)
  assert.deepEqual(d.headers,['f','b','8','c','d'].map(c=>c.repeat(64)))
  assert.equal(d.sent.length,0)
  await openAfterWake(d,launch)
  assert.ok(actions(d).includes('instant'))
  assert.ok(actions(d).includes('sameOutfit'))
  assert.equal(d.sent[0].options.instant,'12345')
  assert.equal(d.sent[0].options.revision,preparedId)
  assert.equal(d.sent[1].options.revision,laterProfile.revision)
  assert.equal((await d.relay({op:'avatarStatus'})).keepPreview,preparedId)
  assert.equal(d.downloads.length,5)
})

test('a different outfit never reuses a breathing preview, including during retries',async()=>{
  const next={...laterProfile,outfit:'0'.repeat(64)}
  const d=await prepare({simulate:true,answers:[breathingProfile,next,next]})
  await d.run(1)
  await d.fire()
  assert.deepEqual(d.headers.slice(0,4),['f','b','9','8'].map(c=>c.repeat(64)))
  await openAfterWake(d,launch)
  assert.equal(d.sent[0].options.revision,next.revision)
  assert.equal((await d.relay({op:'avatarStatus'})).keepPreview,undefined)
  const old=await prepare({simulate:true,answers:[breathingProfile,next]})
  await old.run(1)
  await openAfterWake(old,launch)
  assert.ok(actions(old).includes('newOutfit'))
  assert.equal((await old.relay({op:'avatarStatus'})).keepPreview,undefined)
})

test('missing pose downloads retry independently, with no repeated successful file downloads',async()=>{
  const d=await prepare({simulate:true,missing:true,answers:Array(5).fill(completeProfile)})
  await d.run(1)
  for(let i=0;i<4;i++)await d.fire()
  assert.deepEqual(d.lookupTimes,[0,60000,180000,300000,600000])
  assert.equal(d.checks.filter(c=>c.motion && !c.extra).length,5)
  assert.equal(d.checks.filter(c=>c.extra).length,1)
  assert.equal(d.headers.length,3)
  assert.equal(d.timers.size,0)
})

test('missing reactions alone retry without fetching the already cached motion or idle again',async()=>{
  const d=await prepare({simulate:true,answers:[{...completeProfile,extra:undefined,extraMask:0},completeProfile]})
  await d.run(1)
  assert.ok(actions(d).includes('waitExtra'))
  assert.equal(d.headers.length,3)
  await d.fire()
  assert.equal(d.timers.size,0)
  assert.equal(d.headers.length,4)
  assert.equal(d.checks.filter(c=>c.motion).length,2)
})

test('hourly retry cooldown bounds a permanently incomplete outfit, manual tests bypass it',async()=>{
  const background={...prefetch}
  const d=await prepare({simulate:true,background,answers:Array(10).fill(breathingProfile)})
  await d.run(1)
  for(let i=0;i<4;i++) await d.fire()
  d.advance(3000000)
  await d.run(3600001)
  assert.equal(d.timers.size,0)
  assert.ok(actions(d).includes('cooldown'))
  background.test=true
  await d.run(3600002)
  assert.equal(d.timers.size,1)
  background.test=false
  d.advance(18000000)
  await d.run(21600001)
  assert.equal(d.timers.size,1)
  await d.relay({op:'preflight'})
  assert.equal(d.timers.size,0)
})

test('a manual test that caught the old outfit rechecks before priming the inactive slot',async()=>{
  const d=await prepare({simulate:true,background:{...prefetch,test:true},
    answers:[{...completeProfile,revision:wake.revision,outfit:'0'.repeat(64)},laterProfile,laterProfile]})
  await d.run(1)
  assert.ok(actions(d).includes('sameOnWatch'))
  assert.equal(d.store.get('muse-still-hint-v1'),'')
  await d.fire()
  assert.equal(d.timers.size,0)
  await openAfterWake(d,launch)
  assert.equal(d.sent[0].options.instant,'12345')
  assert.equal(d.sent[0].options.slot,1)
})

test('foreground diagnostics distinguish expired and missing hints from missing cache files',async()=>{
  for (const action of ['noHint','hintExpired','fileMissing','baseChanged','slotChanged','fileChanged']) {
    const d=await prepare({simulate:true,answers:[completeProfile,completeProfile]})
    await d.run(1)
    const k='muse-native-v1-muse-still-224-1.png'
    const msg={...launch}
    if(action==='noHint') d.store.delete('muse-still-hint-v1')
    if(action==='fileMissing') d.store.delete(k)
    if(action==='hintExpired') d.advance(3600000)
    if(action==='baseChanged') msg.revision='0'.repeat(64)
    if(action==='slotChanged') msg.slot=0
    if(action==='fileChanged') d.store.set(k,JSON.stringify({...JSON.parse(d.store.get(k)),outfit:'4'.repeat(64)}))
    await openAfterWake(d,msg)
    assert.ok(actions(d).includes(action),action)
    assert.ok(!d.sent.some(f=>f.options.instant))
    assert.ok(!JSON.stringify(d.events).includes(completeProfile.outfit))
  }
})

test('a legacy last-known result still rechecks for live changes without a stored outfit ID',async()=>{
  const saved={revision:wake.revision,edge:224,lastKnown:true,extra:completeProfile.extra}
  const d=await prepare({simulate:true,background:{...prefetch,poses:true,extraRevision:completeProfile.extra},
    answers:[saved,laterProfile,laterProfile]})
  await d.run(1)
  assert.equal(d.timers.size,1)
  assert.ok(actions(d).includes('lastKnown'))
  assert.equal(d.downloads.length,0)
  assert.equal((await d.fire()).count,4)
  assert.equal(d.timers.size,0)
  await openAfterWake(d,launch)
  assert.equal(d.sent[0].options.instant,'12345')
  assert.equal(d.sent[0].options.revision,laterProfile.revision)
})
