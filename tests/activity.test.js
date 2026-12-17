import {test} from 'node:test'
import assert from 'node:assert/strict'
import {activityReader} from '../lib/activity.js'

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
