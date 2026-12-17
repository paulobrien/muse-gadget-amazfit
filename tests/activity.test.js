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
    {audio:5000,active:2000,match:true,live:4000,liveActive:2000,toc:104,mode:'Prefix',visible:0})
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

// The Active 3 Premium reported Opus TOC 88 (three 20 ms SILK flags),
// 9.4s saved, 4.5s activity and just 0.1s readable during a 9.9s take.
function recorded88() {
  const data=micData(157,0,0,110)
  for(let i=0;i<157;i++) {
    data[i*110+8]=88
    data[i*110+9]=i>=10 && i<85 ? 224 : 0
  }
  return data
}

test('Opus 88 live capture works with a 4096-byte limit, stale stat and exact length readers',()=>{
  const data=recorded88()
  for(const policy of ['limited','exact','locked','stale','snapshot']) {
    let size=0, status, now, largest=0
    const io={
      size:()=>policy==='limited' ? 0 : size,
      peekRecording:(pos,n)=>{
        largest=Math.max(largest,n)
        if(n>4096 || (policy==='exact' && pos+n>size) ||
           (policy==='locked' && size>220) || (policy==='snapshot' && pos>0)) throw Error('Live read failed')
        const end=policy==='stale' ? Math.min(size,220) : size
        return data.slice(pos,Math.min(pos+n,end))
      },
      read:()=>data.slice(0,size)
    }
    const stats={}, scan=activityReader(io,0,stats)
    for(now=200;now<=9800;now+=200) {
      size=110*Math.max(0,Math.floor((now-660)/60))
      status=scan(now)
      if(status==='stop') break
    }
    assert.ok(largest<=4096)
    assert.equal(status,'stop',policy)
    assert.equal(stats.active,4500)
    assert.ok(now>=7300 && now<=8000,policy+' '+now)
    size=data.length
    assert.equal(inspectRecording(io,size,stats).match,true)
  }
})

test('a stalled snapshot or a changed prefix must never count as quiet',()=>{
  const data=recorded88()
  const io={size:()=>data.length,peekRecording:()=>{throw Error()},read:()=>data.slice(0,220)}
  const stats={}, scan=activityReader(io,0,stats)
  for(let t=200;t<9900;t+=200) assert.notEqual(scan(t),'stop')
  assert.equal(stats.audio,undefined)
  io.size=()=>220
  scan(11000)
  assert.equal(stats.audio,120)
  data[9]=128
  io.size=()=>data.length
  io.read=()=>data
  assert.equal(scan(12000),'Stop • file changed')
})

test('an ignored seek at the 4 KiB boundary can recover from a verified snapshot',()=>{
  const data=recorded88(), stats={}
  let size=0,status
  const scan=activityReader({size:()=>size,
    peekRecording:(_,n)=>data.slice(0,Math.min(size,n)),read:()=>data.slice(0,size)},0,stats)
  for(let t=200;t<=8000;t+=200){
    size=Math.max(0,Math.floor((t-660)/60))*110
    status=scan(t)
    if(status==='stop') break
  }
  assert.equal(status,'stop')
  assert.equal(stats.mode,'File')
  assert.equal(stats.active,4500)
})

test('TOC 88, 1% stat and one readable packet can recover via either independent reader',()=>{
  const data=recorded88()
  for(const local of [true,false]) for(const path of ['Seq','File','frozen']) {
    let size=0, state, calls=0
    const stats={}
    const io={
      size:()=>{calls++; return Math.min(size,110)},
      peekRecording:(pos,n)=>data.slice(pos,Math.min(110,size,pos+n)),
      sequentialRecording:limit=>data.slice(0,Math.min(limit,size,path==='Seq'?size:110)),
      read:()=>data.slice(0,Math.min(size,path==='File'?size:110))
    }
    const scan=activityReader(io,0,stats,local)
    for(let now=200;now<=9800;now+=200){
      size=110*Math.max(0,Math.floor((now-480)/60))
      state=scan(now)
      if(local && now<2400) assert.equal(calls,0)
      if(state==='stop') break
    }
    assert.equal(stats.visible,110)
    if(path==='frozen') {
      assert.notEqual(state,'stop')
      assert.equal(stats.audio,60)
    } else {
      assert.equal(state,'stop',path)
      assert.equal(stats.mode,path)
      assert.equal(stats.active,4500)
    }
    const report=inspectRecording({read:()=>data},data.length,stats)
    assert.equal(report.match,true)
    assert.equal(report.visible,1)
    if(local) {
      if (path!=='Seq') assert.equal(report.probes.seq,'1%')
      if (path!=='File') assert.equal(report.probes.file,'1%')
    } else assert.equal(report.probes,undefined)
  }
})

test('a repeated exact-offset packet is identified after Stop and cannot authorise a send',()=>{
  const data=recorded88(), stats={}
  const io={size:()=>110,read:()=>data.slice(0,110),
    sequentialRecording:()=>data.slice(0,110),peekRecording:()=>data.slice(0,110)}
  const scan=activityReader(io,0,stats,true)
  for(let t=200;t<=6400;t+=200) assert.notEqual(scan(t),'stop')
  const report=inspectRecording({read:()=>data},data.length,stats)
  assert.equal(report.probes.exact,'diff')
  assert.equal(stats.audio,60)
})
