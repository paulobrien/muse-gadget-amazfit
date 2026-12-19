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

function inboxHarness() {
  const labels=[],requests=[],files=new Map(),timers=new Map(),events={},shown=[]
  let next,receive,displayError,metadata
  const close=watchPortrait({
    idle:()=>true,now:()=>0,status:v=>labels.push(v),
    read:()=>metadata,write:(_,v)=>{metadata=v},size:path=>files.get(path),
    display:(path,edge)=>{if(displayError) return displayError;shown.push([path,edge]);return true},
    listen:fn=>{receive=fn},unlisten:()=>{},next:()=>{const f=next;next=null;return f},
    every:(fn,ms)=>{timers.set(ms,fn);return ms},cancel:ms=>timers.delete(ms),
    request:async msg=>requests.push(msg)
  })
  return {files,labels,requests,timers,events,shown,close,
    saved:()=>JSON.parse(metadata),
    fail:label=>{displayError=label},
    send:(slot,extra={})=>{
      next={params:{type:'muse',slot,edge:'224',revision:(Number(slot)?'a':'b').repeat(64)},
        readyState:'transferred',filePath:'data://download/muse-'+slot+'.png',
        fileSize:1204224,on:(name,fn)=>{events[name]=fn},...extra}
      receive()
    }}
}

test('a complete inbox event can precede a readable sheet, with numeric strings and split paths',()=>{
  const t=inboxHarness()
  t.send('0',{readyState:'transferring',fileSize:0,filePath:'data://download/zepp.1/',fileName:'muse-0.png'})
  t.events.progress({data:{fileSize:1204224,loadedSize:100}})
  t.events.change({data:{readyState:'transferred'}})
  assert.equal(t.labels.at(-1),'Checking file')
  t.timers.get(5000)()
  assert.equal(t.requests.length,0)
  t.files.set('download/zepp.1/muse-0.png',100)
  t.timers.get(500)()
  assert.equal(t.shown.length,0)
  t.files.set('download/zepp.1/muse-0.png','1204224')
  t.timers.get(500)()
  t.events.change({data:{readyState:'transferred'}})
  assert.deepEqual(t.shown,[['data://download/zepp.1/muse-0.png',224]])
  assert.equal(t.saved().slot,0)
  assert.equal(t.labels.at(-1),'Avatar updated')
  assert.equal(t.timers.has(500),false)
  t.close()
})

test('a missing or incomplete update times out locally without replacing the previous slot',()=>{
  for (const [attrs,size,error] of [
    [{},0,'File not found'],
    [{},1024,'Size 1/1176K'],
    [{fileSize:0},1204224,'No file size'],
    [{filePath:'data://../muse-1.png'},1204224,'Avatar path error']
  ]) {
    const t=inboxHarness()
    t.files.set('download/muse-0.png',1204224)
    t.send(0)
    t.files.set('download/muse-1.png',size)
    t.send(1,attrs)
    for(let i=0;i<8;i++) t.timers.get(500)()
    assert.equal(t.timers.has(500),false)
    assert.equal(t.labels.at(-1),error)
    assert.equal(t.saved().slot,0)
    assert.equal(t.shown.length,1)
    t.close()
  }
})

test('close cancels local retries and dimension errors are visible',()=>{
  const t=inboxHarness()
  t.send(0)
  const retry=t.timers.get(500)
  t.close()
  assert.equal(t.timers.size,0)
  t.files.set('download/muse-0.png',1204224)
  retry()
  assert.equal(t.shown.length,0)
  const other=inboxHarness()
  other.files.set('download/muse-0.png',1204224)
  other.fail('Image 123x456')
  other.send(0)
  assert.equal(other.labels.at(-1),'Image 123x456')
  other.close()
})

test('a failed inbox entry cannot block the completed retry on launch',()=>{
  const shown=[]
  const files=[{readyState:'error'},{readyState:'transferred',
    fileSize:1204224,filePath:'data://download/muse-224-0.png',
    params:{type:'muse',slot:0,edge:224,revision:'b'.repeat(64)}}]
  let saved
  const close=watchPortrait({
    idle:()=>true,now:()=>0,read:()=>saved,write:(_,v)=>{saved=v},size:()=>1204224,
    display:path=>{shown.push(path);return true},next:()=>files.shift(),
    listen:()=>{},unlisten:()=>{},every:()=>1,cancel:()=>{}
  })
  assert.deepEqual(shown,['data://download/muse-224-0.png'])
  assert.equal(JSON.parse(saved).slot,0)
  close()
})
