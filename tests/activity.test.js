import {test} from 'node:test'
import assert from 'node:assert/strict'
import {activityReader,inspectRecording} from '../lib/activity.js'

// Each mock Opus packet contains a single 20 ms SILK/hybrid activity flag.
function run({clock=now=>now-600, active=t=>t<6000, fragment=0, probe=false}={}) {
  const data=new Uint8Array(11*1500)
  for (let n=0;n<1500;n++) {
    data.set([0,0,0,3,0,0,0,0,104,active(n*20)?128:0,0],n*11)
  }
  let size=0, status
  const stats={}
  const read=(at,len)=>data.slice(at,Math.min(at+len,size))
  const scan=activityReader({
    size:()=>probe ? 0 : size, readChunk:read, peekRecording:read
  },0,stats)
  for(let now=200;now<=12000;now+=200) {
    size=now<800 ? 0 : Math.max(0,Math.floor(clock(now)/20)*11+fragment)
    status=scan(now)
    if(status==='stop') return {...stats,status,now}
  }
  return {...stats,status}
}

test('continuous live reads can have a fixed offset from the recording clock',()=>{
  const speaking=run({active:()=>true})
  assert.equal(speaking.first,800)
  assert.equal(speaking.updates,57)
  assert.equal(speaking.status,'Auto listening')
  for(const delay of [300,600,800,1000,1200]){
    const result=run({clock:now=>now-delay})
    assert.equal(result.stopped,true)
    assert.equal(result.delay,delay)
    assert.ok(result.now>=7600+delay && result.now<7800+delay)
  }
})

test('read jitter and recurring packet fragments require actual complete quiet packets',()=>{
  for(const probe of [false,true]) {
    for(const fragment of [1,4,8,10]) {
      const result=run({fragment,probe})
      assert.equal(result.now,8400)
      assert.equal(result.longest,1800)
      const interrupted=run({fragment,probe,active:t=>t<6000 || t>=7600})
      assert.equal(interrupted.stopped,undefined)
    }
  }
  const jittered=run({clock:now=>now-600-(now%400?60:0)})
  assert.equal(jittered.stopped,true)
})

test('falling behind, a single stale batch, no speech or a late restart cannot trigger stop',()=>{
  for(const clock of [t=>0.8*(t-600), t=>t-1600,
    t=>Math.min(t-600,7000),t=>t<9000?0:8000,
    t=>t<7000?t-600:t-1200]){
    assert.equal(run({clock}).stopped,undefined)
  }
  assert.equal(run({active:()=>false}).seen,false)
  assert.equal(run({active:t=>t<6000 || t>=7480}).stopped,undefined)
})

function micData(count, start=20, end=120, length=11) {
  const data=new Uint8Array(length*count)
  for(let n=0;n<count;n++) data.set([0,0,0,length-8,0,0,0,n,104,n>=start && n<end ? 128 : 0,0],n*length)
  return data
}

test('stale length and ignored nonzero file offsets cannot replay opening silence',()=>{
  const data=micData(250)
  let size=0, state
  const live={}
  const io={size:()=>0,peekRecording:(_,len)=>data.slice(0,Math.min(size,len)),read:()=>data}
  const scan=activityReader(io,0,live)
  for(let t=200;t<=4000;t+=200) {
    size=t/20*11
    state=scan(t)
    if(t<4000) assert.notEqual(state,'stop')
  }
  assert.equal(state,'stop')
  assert.deepEqual(inspectRecording(io,data.length,live),
    {audio:5000,active:2000,match:true,live:4000,liveActive:2000,toc:104})
  data[9]^=128
  assert.equal(inspectRecording(io,data.length,live).match,false)
})

test('4.3s of genuine buffered speech stays manual and is visible on the final check',()=>{
  const data=micData(400,185,300)
  const live={}
  const io={size:()=>0,peekRecording:()=>data.subarray(0,185*11),read:()=>data}
  assert.equal(activityReader(io,0,live)(8000),'Audio delayed')
  assert.equal(live.delay,4300)
  assert.equal(live.seen,false)
  const report=inspectRecording(io,data.length,live)
  assert.equal(report.match,true)
  assert.equal(report.liveActive,0)
  assert.equal(report.active,2300)
  assert.equal(report.audio,8000)
  assert.equal(inspectRecording(io,data.length-1,live),null)
  assert.equal(inspectRecording(io,100000,live),null)
})

test('large files switch to a checked overlap, wrong offset or changed bytes fail closed',()=>{
  const data=micData(1250,10,1020,70)
  for (const ignore of [false,true]) {
    let size=0, state
    const scan=activityReader({peekRecording:(at,n)=>{
      if(ignore) at=0
      return data.slice(at,Math.min(size,at+n))
    }},0)
    for(let t=200;t<=22000;t+=200) {
      size=t/20*70
      state=scan(t)
      if(state.startsWith('Stop •') || state==='stop') break
    }
    assert.equal(state,ignore ? 'Stop • file changed' : 'stop')
  }
})
