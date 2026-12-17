import {test} from 'node:test'
import assert from 'node:assert/strict'
import {watchPortrait} from '../lib/outfit.js'

test('the cached portrait survives interrupted and malformed updates, and changes only on complete delivery', () => {
  const files = new Map(), screens=[], calls=[]
  let idle=false, clock=0, incoming, tick, receive, change
  const io={
    idle:()=>idle, now:()=>clock,
    size:path=>files.get(path),
    read:path=>files.get(path),
    write:(path,meta)=>files.set(path,meta),
    display:src=>{screens.push(src);return true},
    request:async msg=>calls.push(msg),
    every:fn=>{tick=fn;return 4},
    cancel:id=>assert.equal(id,4),
    listen:fn=>{receive=fn}, unlisten:()=>{},
    next:()=>{const file=incoming; incoming=null; return file}
  }
  function deliver(slot,revision,size=999) {
    files.set('download/muse-'+slot+'.png',size)
    incoming={params:{type:'muse',slot,revision,size:999},filePath:'data://download/muse-'+slot+'.png',
      on:(event,fn)=>{change=state=>fn({data:{readyState:state}})}}
    receive()
  }
  const close=watchPortrait(io)
  tick()
  assert.equal(calls.length,0)
  idle=true
  tick()
  tick()
  assert.deepEqual(calls,[{op:'avatar',slot:0,revision:''}])
  const a='a'.repeat(64),b='b'.repeat(64)
  deliver(0,a)
  assert.equal(screens.length,0)
  change('transferred')
  assert.equal(screens.length,1)
  clock+=900000
  tick()
  assert.deepEqual(calls[1],{op:'avatar',slot:1,revision:a})
  deliver(1,b)
  change('error')
  deliver(1,b,500)
  change('transferred')
  deliver(1,'invalid')
  change('transferred')
  assert.equal(screens.length,1)
  deliver(1,b)
  close()
  change('transferred')
  assert.equal(screens.length,1)
  const end=watchPortrait(io)
  assert.deepEqual(screens,['data://download/muse-0.png','data://download/muse-0.png'])
  deliver(1,b)
  change('transferred')
  assert.equal(screens[2],'data://download/muse-1.png')
  end()
})

test('a failed check retries, reports progress and releases the display after a bounded interval', async () => {
  let tick, now=0, receive, incoming, idle=true
  const messages=[], holds=[], requests=[]
  const stages=[{stage:'busy'},{stage:'checking'},{stage:'transfer',percent:42},{stage:'sent'}]
  let saved=''
  const close=watchPortrait({
    idle:()=>idle,now:()=>now,awake:v=>holds.push(v),status:v=>messages.push(v),
    size:()=>999,read:()=>saved,write:(_,data)=>{saved=data},display:()=>true,
    listen:fn=>{receive=fn},unlisten:()=>{},
    next:()=>{const f=incoming;incoming=null;return f},
    every:fn=>{tick=fn;return 3},cancel:()=>{},
    request:async msg=>{requests.push(msg.op);return stages.shift()}
  })
  assert.equal(holds.at(-1),true)
  const step=async ms=>{now+=ms;tick();await Promise.resolve()}
  await step(5000)
  assert.equal(messages.at(-1),'Avatar busy')
  assert.equal(holds.at(-1),false)
  await step(25000)
  assert.equal(requests.length,1)
  await step(5000)
  idle=false
  await step(5000)
  assert.equal(requests.length,2)
  idle=true
  await step(5000)
  assert.equal(messages.at(-1),'Avatar 42%')
  await step(5000)
  incoming={params:{type:'muse',slot:0,size:999,revision:'a'.repeat(64)},
    filePath:'/untrusted/path',fileName:'muse-0.png',readyState:'transferred'}
  receive()
  assert.equal(messages.at(-1),'Avatar updated')
  assert.deepEqual(requests,['avatar','avatar','avatarStatus','avatarStatus'])
  await step(60000)
  assert.equal(requests.length,4)
  close()
})

test('a slow transfer cannot hold the screen indefinitely or override a late success', async () => {
  let now=0, tick, receive, incoming, finish
  const holds=[], labels=[]
  let saved=''
  const close=watchPortrait({
    idle:()=>true,now:()=>now,awake:v=>holds.push(v),status:v=>labels.push(v),
    size:()=>3,read:()=>saved,write:(_,data)=>{saved=data},display:()=>true,
    listen:fn=>{receive=fn},unlisten:()=>{},next:()=>incoming,
    every:fn=>{tick=fn;return 4},cancel:()=>{},
    request:()=>new Promise(resolve=>{finish=resolve})
  })
  tick()
  finish({stage:'transfer',percent:50})
  await Promise.resolve()
  now=245000
  tick()
  assert.equal(holds.at(-1),false)
  incoming={params:{type:'muse',slot:0,size:3,revision:'a'.repeat(64)},
    filePath:'data://muse-0.png',readyState:'transferred'}
  receive()
  finish({stage:'failed'})
  await Promise.resolve()
  assert.equal(labels.at(-1),'Avatar updated')
  close()
})

test('old binary metadata restores offline and obtains a matching palette without replacing the image',async()=>{
  let saved, tick, request, message
  const old={revision:'f'.repeat(64),size:801,path:'download/muse-1.png',slot:1}
  const shown=[],colours=[]
  saved=Uint8Array.from(JSON.stringify(old),s=>s.charCodeAt(0)).buffer
  const close=watchPortrait({
    read:()=>saved,write:(key,value)=>{saved=value},
    idle:()=>true,now:()=>1,size:()=>801,status:v=>{message=v},
    display:s=>{shown.push(s);return true},palette:s=>colours.push(s),
    listen:()=>{},next:()=>null,unlisten:()=>{},
    every:fn=>{tick=fn;return 1},cancel:()=>{},
    request:async req=>{request=req;return {stage:'current',revision:old.revision,palette:'ff8080ffff80'}}
  })
  assert.deepEqual(shown,['data://download/muse-1.png'])
  tick()
  await Promise.resolve()
  assert.equal(request.revision,old.revision)
  assert.equal(colours.at(-1),'ff8080ffff80')
  assert.equal(JSON.parse(saved).palette,colours.at(-1))
  assert.equal(message,'')
  assert.equal(shown.length,1)
  close()
})
