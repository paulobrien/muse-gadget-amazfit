import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSession } from '../lib/session.js'

function setup() {
  let size = 0, level = 40, creates = 0, writes = 0, state
  const events = {}
  const player = {
    event: { PREPARE:1, PLAY:2, PAUSE:3, STOP:4, COMPLETE:5 },
    source: { FILE:1 },
    addEventListener(id, cb) { events[id]=cb },
    getVolume() { return level },
    setVolume(value) { level=value; writes++; return true },
    setSource() {}, prepare() { events[1](true) }, start() { events[2](true) }, stop() {}
  }
  const mic = {
    event:{START:6,STOP:7}, addEventListener(id,cb) { events[id]=cb },
    setFormat() {}, start() { events[6](true) }, stop() { size=100; events[7]() }
  }
  let tick
  const controls = {
    player:()=>++creates===1 ? player : null, recorder:()=>mic, opus:1, size:()=>size,
    erase:()=>true, awake() {}, now:()=>1000, every:fn=>{tick=fn;return 1}, cancel() {}
  }
  const app=createSession(controls,s=>{state=s.phase})
  app.open()
  return { app,player,controls,stats:()=>({creates,writes,level,state}),
    play() { app.testMic(); app.main(); tick(); app.main() },
    complete() { events[5]() } }
}

test('changing volume during playback reuses the active player and survives replay',()=>{
  const d=setup()
  d.play()
  assert.deepEqual(d.stats(),{creates:1,writes:0,level:40,state:'playing'})
  assert.equal(d.app.volume(),40)
  assert.equal(d.app.volume(60),60)
  assert.deepEqual(d.stats(),{creates:1,writes:1,level:60,state:'playing'})
  d.complete()
  d.app.main()
  assert.equal(d.app.volume(),60)
  assert.deepEqual(d.stats(),{creates:1,writes:1,level:60,state:'playing'})
  d.app.close()
  assert.equal(d.app.volume(20),null)
  assert.equal(d.stats().writes,1)
})

test('volume access stays local and rejects missing, failed or invalid values',()=>{
  const d=setup()
  for (const n of [-5,105,NaN,1.2,'30']) assert.equal(d.app.volume(n),null)
  assert.equal(d.stats().writes,0)
  d.player.getVolume=()=>-1
  assert.equal(d.app.volume(),null)
  d.player.getVolume=()=>{throw Error('not supported')}
  assert.equal(d.app.volume(),null)
  d.player.setVolume=()=>false
  assert.equal(d.app.volume(15),null)
  assert.equal(d.stats().state,'idle')
  d.app.close()
  const absent=setup()
  absent.controls.player=()=>null
  assert.equal(absent.app.volume(),null)
  absent.app.close()
})
