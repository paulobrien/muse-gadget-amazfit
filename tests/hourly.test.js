import {test} from 'node:test'
import assert from 'node:assert/strict'
import {schedule, snapshot, statusLine, notifyPhone, testAlarm} from '../lib/hourly.js'
import {watchPortrait} from '../lib/outfit.js'

test('one alarm is persistent, hourly and starts after two minutes',()=>{
  const alarms=[]
  const alarm={getAllAlarms:()=>alarms.map(()=>7),REPEAT_HOUR:9,set:options=>{alarms.push(options);return 7}}
  assert.equal(schedule(alarm),'First sync in 2m')
  assert.equal(schedule(alarm),'Hourly set')
  assert.deepEqual(alarms,[{url:'app-service/hourly',delay:120,store:true,repeat_type:9,repeat_period:1,repeat_duration:1}])
  assert.equal(schedule({...alarm,getAllAlarms:()=>[],set:()=>0}),'Sync unavailable')
  assert.equal(schedule({}),'Sync unavailable')
})

test('wake sends minimal metadata and the newest status wins',()=>{
  const revision='c'.repeat(64)
  const saved={slot:0,revision,edge:224,motion:{slot:0,parent:revision},palette:'unused',path:'unused'}
  const fs={readFileSync:()=>Uint8Array.from(Buffer.from(JSON.stringify(saved))).buffer}
  assert.deepEqual(snapshot(fs,5),{op:'hourly',at:5,prefetch:true,stillOnly:true,revision,slot:0,poses:true,preview:true,extras:true,extraRevision:''})
  saved.pending=true
  assert.equal(snapshot(fs,6).slot,-1)
  assert.equal(snapshot({},7).slot,-1)
  assert.equal(statusLine({at:120000,stage:'offline'},{at:90000,stage:'current'},180000),'Offline 1m ago')
  assert.equal(statusLine({at:120000,stage:'woke'},{at:120000,stage:'sent'},180000),'Sent 1m ago')
})

test('reopening installs both staged sheets, rejects stale deliveries and preserves the old pair on interruption',()=>{
  const before='b'.repeat(64), revision='c'.repeat(64)
  let meta={slot:0,revision:before,edge:224,size:5,path:'cached-muse-224-0.png'}
  const seen=[]
  const file=(type,base)=>({readyState:'transferred',filePath:'data://muse-'+(type==='motion'?'motion-':'')+'224-1.png',
    params:{type,base,parent:revision,slot:1,revision:type==='motion'?'d'.repeat(64):revision,edge:224,size:5}})
  const queue=[file('muse','a'.repeat(64))]
  let receive
  const close=watchPortrait({next:()=>queue.shift(),listen:fn=>{receive=fn},unlisten(){},idle:()=>true,
    now:()=>0,every:()=>1,cancel(){},size:()=>5,read:()=>JSON.stringify(meta),write:(_,s)=>{meta=JSON.parse(s)},
    display:p=>{seen.push(p);return 224},motion:p=>{seen.push(p);return true}})
  assert.equal(meta.revision,before)
  assert.equal(seen.length,1)
  queue.push(file('muse',before),file('motion',before))
  receive()
  assert.equal(meta.revision,revision)
  assert.equal(meta.motion.parent,revision)
  assert.equal(seen.length,3)
  close()
})

test('test alarm leaves the recurring alarm untouched and rejects repeat taps',()=>{
  const alarm={REPEAT_ONCE:0,getAllAlarms:()=>[5,6],set:()=>assert.fail()}
  assert.equal(testAlarm(alarm),'Test pending')
  assert.equal(testAlarm({...alarm,getAllAlarms:()=>[]}),'Test unavailable')
  assert.equal(statusLine({stage:'testing',at:120000},{stage:'current',at:110000},130000),'Test pending')
  assert.equal(statusLine({stage:'testing',at:120000},null,200000),'No wake seen')
})

test('timer-free handshake validates the app, handles teardown and sends only once',()=>{
  for (const outcome of ['open','closed','handed','packet','startFailed']) {
    const sent=[], marks=[]
    let deliver
    const wire={appId:17,appDevicePort:20,appSidePort:0,
      on:(name,fn)=>{assert.equal(name,'raw');deliver=fn},
      readBin:data=>data,
      sendShake(){ if(outcome==='startFailed') throw Error() },
      sendJson(data){
        assert.equal(wire.appSidePort,44)
        if (outcome==='packet') throw Error()
        sent.push(data)
      }}
    const release=notifyPhone(wire,{op:'hourly'},s=>marks.push(s),()=>outcome==='open')
    const ack={appId:17,port1:20,port2:44,flag:1,version:1,type:1}
    for (const change of [{appId:4},{port1:19},{port2:0},{type:4}]) deliver({...ack,...change})
    assert.equal(sent.length,0)
    if (outcome==='closed') release()
    deliver(ack)
    deliver(ack)
    release()
    assert.equal(marks.at(-1),outcome==='closed'?'hello':outcome)
    assert.equal(wire.appSidePort,0)
    assert.equal(sent.length,outcome==='handed'?1:0)
  }
})

test('a manual test only forces a fresh download during its wake window',()=>{
  const fs={readFileSync:({path})=>JSON.stringify(path==='muse-wake.json' ? {at:1000,stage:'testing'} :
    {revision:'a'.repeat(64),slot:0,edge:224})}
  assert.equal(snapshot(fs,61000).test,true)
  assert.equal(snapshot(fs,3610000).test,undefined)
  assert.equal(statusLine(null,{stage:'transfer',at:5000,percent:40},65000),'BLE 40% 1m ago')
})

test('an open watch follows a background transfer then rechecks the active revision',async()=>{
  const requests=[],labels=[]
  let tick,now=1800000000000
  const close=watchPortrait({idle:()=>true,now:()=>now,read:()=>'',listen(){},unlisten(){},next(){},
    every:fn=>{tick=fn;return 1},cancel(){},status:v=>labels.push(v),request:async msg=>{
      requests.push(msg.op)
      return requests.length===1 ? {stage:'background',percent:51} : {stage:'download'}
    }})
  tick()
  await Promise.resolve()
  assert.equal(labels.at(-1),'Avatar 51%')
  now+=5000
  tick()
  await Promise.resolve()
  assert.deepEqual(requests,['avatar','avatar'])
  assert.equal(labels.at(-1),'Getting avatar')
  close()
})

test('file failure snapshot distinguishes cancellation and preserves known progress',()=>{
  const label=(stage,percent)=>statusLine(null,{stage,at:5000,percent},1505000)
  assert.equal(label('failedFile'),'File failed 25m ago')
  assert.equal(label('failedFile',35),'Fail 35% 25m ago')
  assert.equal(label('cancelled',0),'Stop 0% 25m ago')
  assert.equal(label('retry',30),'Retrying 25m ago')
})

test('reactions restore with the matching outfit and reject an earlier outfit',()=>{
  const parent='b'.repeat(64),revision='c'.repeat(64)
  let meta={slot:0,edge:224,path:'muse-224-0.png',revision:parent,size:5}
  const queue=[],seen=[]
  let receive
  const start=()=>watchPortrait({next:()=>queue.shift(),listen:fn=>{receive=fn},unlisten(){},idle:()=>true,
    now:()=>0,every:()=>1,cancel(){},size:()=>5,read:()=>JSON.stringify(meta),write:(_,s)=>{meta=JSON.parse(s)},
    display:()=>224,motion:()=>true,extra:(src,bits)=>{seen.push(bits);return true}})
  const close=start()
  const file=base=>({readyState:'transferred',filePath:'data://muse-extra-224-0.png',fileSize:5,
    params:{type:'extra',mask:5,slot:0,parent:base,revision,edge:224}})
  queue.push(file('d'.repeat(64)),file(parent))
  receive()
  assert.deepEqual(seen,[5])
  assert.equal(meta.extra.revision,revision)
  assert.equal(snapshot({readFileSync:()=>JSON.stringify(meta)},10).extraRevision,revision)
  close()
  start()()
  assert.deepEqual(seen,[5,5])
})

test('preview persists, cannot acknowledge a complete animation, and upgrades safely in place',()=>{
  const base='a'.repeat(64),revision='b'.repeat(64)
  let meta={slot:0,edge:224,path:'muse-224-0.png',size:10,revision:base}
  const calls=[],seen=[],queue=[],receipts=[]
  let tick,receive,now=0
  const file=(type,rev=revision)=>({readyState:'transferred',
    filePath:'data://muse-'+(type==='preview'?'still-':'')+'224-1.png',
    params:{type,base,revision:rev,edge:224,size:10,slot:1}})
  const start=()=>watchPortrait({receipt:(p,a)=>receipts.push(p+' '+a),read:()=>JSON.stringify(meta),write:(_,s)=>{meta=JSON.parse(s)},
    display:(path,edge,still)=>{seen.push(still);return edge},idle:()=>true,size:()=>10,
    now:()=>now,every:fn=>{tick=fn;return 1},cancel(){},next:()=>queue.shift(),
    request:async msg=>{calls.push(msg);return {stage:'checking'}},listen:fn=>{receive=fn},unlisten(){}})
  queue.push(file('preview'))
  let close=start()
  assert.equal(meta.preview,true)
  assert.equal(snapshot({readFileSync:()=>JSON.stringify(meta)},1).upgrade,true)
  close()
  close=start()
  tick()
  assert.equal(calls[0].revision,'')
  assert.equal(seen.at(-1),true)
  queue.push(file('muse','c'.repeat(64)))
  receive()
  assert.equal(meta.preview,true)
  queue.push(file('muse'),file('preview'))
  receive()
  assert.equal(meta.preview,undefined)
  assert.equal(meta.revision,revision)
  assert.equal(seen.at(-1),false)
  close()
  assert.deepEqual(receipts,['preview installed','muse rejected','muse installed','preview kept'])
  assert.equal(statusLine(null,{stage:'previewSent',at:5000},65000),'Still sent 1m ago')
  const state={stage:'failedFile',part:'muse',attempt:3,at:5000,percent:35}
  assert.equal(statusLine(null,state,65000),'Idle fail #3 35% 1m ago')
})
