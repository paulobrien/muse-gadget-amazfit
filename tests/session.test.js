import { test } from 'node:test'
import assert from 'node:assert/strict'
import { micProbe, transferRate } from '../lib/voice.js'
import { echo } from '../lib/packet.js'
import { RETURN_FILE } from '../lib/bridge.js'
import { createSession, LIMIT, URI } from '../lib/session.js'

function device() {
  const media = {
    event: { START: 1, STOP: 2, PREPARE: 3, PLAY: 4, COMPLETE: 5, PAUSE: 6, PROGRESS: 7 },
    state: { IDLE: 0, RECORDING: 1 }, source: { FILE: 7 },
    listeners: {}, starts: 0, stops: 0, status: 0,
    addEventListener(code, fn) { this.listeners[code] = fn },
    emit(event, value) { this.listeners[this.event[event]](value) },
    getStatus() { return this.status },
    setFormat(codec, options) { this.format = { codec, ...options } },
    setSource(source, options) { this.input = { source, ...options } },
    prepare() { this.prepared = true },
    start() {
      this.starts++
      if (!this.silent && this.event && this.listeners[this.event.PLAY]) this.emit('PLAY',true)
    },
    stop() { this.stops++ }
  }
  return media
}

test('prepare once only on confirmed Speak',()=>{
  const d=rig()
  let n=0
  d.preflight=()=>{n++}
  d.app.main()
  assert.equal(n,0)
  d.rec.emit('START',true)
  assert.equal(n,1)
  d.advance(600)
  assert.equal(n,1)
})

test('neither model restores the old Chat preference or exposes a toggle',()=>{
  for (const active of [true,false]) {
    let reads=0
    const d=rig(active,{readChat(){reads++;return true}})
    assert.equal(reads,0)
    assert.equal(d.state.chat,undefined)
    assert.equal(d.app.toggleChat,undefined)
    d.app.close()
  }
})

function rig(activeVoice=false,options={}) {
  let ms = 0, interval = null
  const d = {
    activeVoice,
    recorder: () => (d.rec = device()),
    player: () => (d.play = device()),
    opus: 23, file: 45,
    size: () => d.file,
    erase() { d.file = 0; return true },
    awake(value) { d.lit = value },
    now: () => ms,
    every(fn, delay) { assert.equal(delay, 100); assert.equal(interval, null); interval = fn; return 1 },
    cancel() { interval = null },
    advance(amount) {
      for (let t = 0; t < amount; t += 100) { ms += 100; if (interval) interval() }
    },
    active: () => !!interval,
    start() { d.app.main(); d.rec.emit('START', true) },
    ready() {
      d.start()
      d.advance(1800)
      d.app.main()
      d.file = 6000
      d.rec.emit('STOP')
      d.advance(200)
      assert.equal(d.state.phase, 'ready')
    }
  }
  Object.assign(d,options)
  d.app = createSession(d, state => { d.state = state })
  d.app.open()
  return d
}

test('no automatic capture, sweep stale files on entry, stop and replay on demand', () => {
  const d = rig()
  assert.equal(d.file, 0)
  assert.equal(d.rec, undefined)
  d.ready()
  assert.deepEqual(d.rec.format, { codec: d.opus, target_file: URI })
  assert.equal(d.rec.stops, 1)
  assert.equal(d.state.duration, 1800)
  assert.equal(d.state.bytes, 6000)
  assert.equal(d.play, undefined)
  d.app.main()
  assert.deepEqual(d.play.input, { source: 7, file: URI })
  assert.equal(d.play.prepared, true)
  assert.equal(d.play.starts, 0)
  d.play.emit('PREPARE', true)
  d.advance(800)
  assert.equal(d.state.time, 800)
  assert.equal(d.play.starts, 1)
  d.play.emit('COMPLETE')
  assert.equal(d.lit, false)
  assert.equal(d.active(), false)
  d.app.main()
  d.play.emit('PREPARE', true)
  d.app.main()
  assert.equal(d.state.phase, 'ready')
  assert.equal(d.file, 6000)
  d.app.remove()
  assert.equal(d.file, 0)
  assert.equal(d.state.phase, 'idle')
})

test('30-second cap, delayed stop and settling file size', () => {
  const d = rig()
  d.start()
  d.rec.status = 1
  let renewed=0
  d.awake = on => { if(on) renewed++ }
  d.advance(LIMIT - 100)
  assert.equal(renewed,2)
  assert.equal(d.rec.stops, 0)
  d.advance(100)
  assert.equal(d.rec.stops, 1)
  d.app.main()
  d.advance(300)
  assert.equal(d.state.phase, 'saving')
  d.rec.emit('STOP')
  d.file = 128
  d.advance(100)
  d.file = 8192
  d.advance(100)
  assert.equal(d.state.phase, 'saving')
  d.advance(100)
  assert.equal(d.state.phase, 'ready')
  assert.equal(d.state.duration, 30000)
  assert.equal(d.state.bytes, 8192)
})

test('recorder IDLE rescues a missing STOP and an empty file times out', () => {
  const d = rig()
  d.start()
  d.advance(700)
  d.app.main()
  d.file = 330
  d.advance(500)
  assert.equal(d.state.phase, 'ready')
  d.app.remove()
  d.start()
  d.app.main()
  d.rec.emit('STOP')
  d.advance(4000)
  assert.equal(d.state.error, 'No audio saved')
  assert.equal(d.active(), false)
})

test('mic rejected, interrupted, never ready or unavailable', () => {
  const d = rig()
  d.app.main()
  d.rec.emit('START', false)
  assert.equal(d.state.error, 'Start rejected')
  d.start()
  d.rec.emit('STOP')
  assert.equal(d.state.error, 'Mic stopped')
  d.app.main()
  d.advance(4000)
  assert.equal(d.state.error, 'Mic timed out')
  const old = d.rec
  d.recorder = () => { throw Error('unavailable') }
  d.app.main()
  old.emit('START', true)
  assert.equal(d.state.phase, 'idle')
  assert.equal(d.active(), false)
})

test('failed decoder and stream interruptions keep the clip available', () => {
  const d = rig()
  d.ready()
  d.app.main()
  d.play.emit('PREPARE', false)
  assert.equal(d.state.error, 'Cannot decode')
  d.app.main()
  d.advance(4000)
  assert.equal(d.state.error, 'Load timed out')
  d.app.main()
  d.play.emit('PREPARE', true)
  d.play.emit('PAUSE')
  assert.equal(d.state.error, 'Interrupted')
  d.app.main()
  d.play.emit('PREPARE', true)
  d.advance(5000)
  assert.equal(d.state.error, 'Play timed out')
  assert.equal(d.file, 6000)
})

test('cancel before start and ignore stale async callbacks', () => {
  const d = rig()
  d.app.main()
  const stale = d.rec
  d.app.main()
  d.ready()
  stale.emit('START', true)
  stale.emit('STOP')
  d.app.main()
  const old = d.play
  d.app.main()
  d.app.main()
  old.emit('PREPARE', true)
  old.emit('COMPLETE')
  assert.equal(old.starts, 0)
  assert.equal(d.state.phase, 'loading')
})

test('exit stops every in-flight operation and deletes local audio', () => {
  for (const phase of ['arming', 'recording', 'saving', 'loading', 'playing']) {
    const d = rig()
    if (phase === 'arming') d.app.main()
    if (phase === 'recording' || phase === 'saving') d.start()
    if (phase === 'saving') d.app.main()
    if (phase === 'playing' || phase === 'loading') { d.ready(); d.app.main() }
    if (phase === 'playing') d.play.emit('PREPARE', true)
    const old = d.play || d.rec
    d.file = 256
    d.app.close()
    d.app.close()
    old.emit('STOP')
    assert.ok(old.stops >= 1)
    assert.equal(d.file, 0)
    assert.equal(d.active(), false)
    assert.equal(d.lit, false)
  }
})

test('failed deletion blocks a new recording until cleanup succeeds', () => {
  const d = rig()
  d.ready()
  d.erase = () => false
  d.app.remove()
  assert.equal(d.state.phase, 'blocked')
  d.app.main()
  assert.equal(d.state.phase, 'blocked')
  assert.equal(d.rec.starts, 1)
  d.erase = () => { d.file = 0; return true }
  d.app.main()
  assert.equal(d.state.phase, 'idle')
})


test('recorder status confirms a missing START and clock rollback cannot disable the cap', () => {
  const d = rig()
  d.app.main()
  d.rec.status = d.rec.state.RECORDING
  d.advance(100)
  assert.equal(d.state.phase, 'recording')
  d.now = () => -3600000
  d.advance(LIMIT)
  assert.equal(d.state.phase, 'saving')
  assert.equal(d.rec.stops, 1)
})

test('a failed stop keeps the original handle for retry instead of opening a second mic', () => {
  const d = rig()
  d.start()
  const mic = d.rec
  const stop = mic.stop
  mic.stop = () => { throw Error('busy') }
  d.app.main()
  assert.equal(d.state.phase, 'stopping')
  mic.stop = stop
  d.app.main()
  assert.equal(mic.stops, 1)
  assert.equal(d.state.phase, 'idle')
  assert.equal(d.rec, mic)
})

test('simple recorder without status or events relies on a non-empty, stable file', () => {
  const d = rig()
  d.recorder = () => (d.rec = { ...device(), event: undefined, state: undefined })
  d.app.main()
  assert.equal(d.state.phase, 'recording')
  d.advance(700)
  d.app.main()
  d.advance(500)
  assert.equal(d.state.phase, 'saving')
  d.file = 4000
  d.advance(200)
  assert.equal(d.state.phase, 'ready')
  assert.equal(d.rec.stops, 1)
})

test('when event registration fails the recorder status still confirms capture', () => {
  const d = rig()
  d.recorder = () => (d.rec = { ...device(), addEventListener() { throw Error() } })
  d.app.main()
  assert.equal(d.state.phase, 'arming')
  d.rec.status = 1
  d.advance(100)
  assert.equal(d.state.phase, 'recording')
  d.app.main()
  d.file = 4000
  d.rec.status = 0
  d.advance(500)
  assert.equal(d.state.phase, 'ready')
})

test('identify the failing step for real-device diagnostics', () => {
  const d = rig()
  d.recorder = () => null
  d.app.main()
  assert.equal(d.state.error, 'No recorder')
  d.recorder = () => ({ ...device(), setFormat() { throw Error() } })
  d.app.main()
  assert.equal(d.state.error, 'Opus setup error')
  d.recorder = () => ({ ...device(), start() { throw Error() } })
  d.app.main()
  assert.equal(d.state.error, 'Mic start error')
})

test('a permission exception at recorder creation has its own actionable message', () => {
  const d = rig()
  d.recorder = () => { throw new Error('PERMISSION DENIED') }
  d.app.main()
  assert.equal(d.state.error, 'Mic denied')
  assert.equal(d.active(), false)
  assert.equal(d.lit, false)
  assert.equal(d.file, 0)
})

test('the manifest enables the phone companion and declares only its expected permissions', async () => {
  const { readFileSync } = await import('node:fs')
  const manifest = JSON.parse(readFileSync(new URL('../app.json', import.meta.url)))
  assert.deepEqual(manifest.permissions, ['device:os.mic', 'data:os.device.info','device:os.alarm'])
  assert.deepEqual(manifest.targets['active-3-premium'].module['app-service'].services,['app-service/hourly'])
  assert.equal(manifest.targets['active-3-premium'].module['app-side'].path, 'app-side/index')
})

function pair() {
  const d = rig()
  d.ready()
  d.audio = Uint8Array.from({ length: d.file }, (_, i) => i % 251)
  d.requests = []
  d.request = async (data, options) => {
    assert.equal(options.dataType, 'bin')
    d.requests.push(data.byteLength)
    return echo(data)
  }
  d.read = path => path === RETURN_FILE ? d.returned : d.audio.buffer
  d.writeReturn = data => { d.returned = data }
  d.size = path => path === RETURN_FILE ? (d.returned?.byteLength || 0) : d.file
  d.erase = () => { d.returned = null; d.file = 0; return true }
  return d
}

const flush = () => new Promise(resolve => setImmediate(resolve))

test('phone test sends only on tap and automatically plays just the verified reply', async () => {
  const d = pair()
  assert.deepEqual(d.requests, [])
  d.app.phone()
  assert.equal(d.state.phase, 'bridge')
  assert.equal(d.play, undefined)
  await flush()
  assert.deepEqual(d.requests, [10, 3082, 2938])
  assert.notEqual(d.returned, d.audio.buffer)
  assert.deepEqual(new Uint8Array(d.returned), d.audio)
  assert.equal(d.state.phase, 'loading')
  assert.equal(d.play.input.file, 'data://mic-return.opus')
  d.play.emit('PREPARE', true)
  assert.equal(d.play.starts, 1)
  d.play.emit('COMPLETE')
  assert.equal(d.state.phase, 'ready')
  assert.equal(d.state.verified, true)
  d.app.main()
  assert.equal(d.play.input.file, 'data://mic-return.opus')
  d.app.main()
  d.app.remove()
  assert.equal(d.returned, null)
  assert.equal(d.file, 0)
})

test('disconnect, damaged audio and failed writes preserve local playback without false success', async () => {
  for (const fault of ['disconnect', 'data', 'direction', 'size', 'file', 'write']) {
    const d = pair()
    const send = d.request
    d.request = async (data, opts) => {
      const reply = await send(data, opts)
      if (data.byteLength === 10) return reply
      if (fault === 'disconnect') throw Error('offline')
      if (fault === 'direction') return data
      if (fault === 'size') return reply.slice(0, -1)
      if (fault === 'data') new Uint8Array(reply)[10] ^= 1
      return reply
    }
    if (fault === 'file') d.writeReturn = data => { d.returned = data; new Uint8Array(data)[3] ^= 1 }
    if (fault === 'write') d.writeReturn = () => { throw Error('full') }
    d.app.phone()
    await flush()
    assert.equal(d.state.phase, 'ready', fault)
    assert.equal(d.state.verified, false)
    assert.ok(d.state.error)
    assert.equal(d.play, undefined)
    assert.equal(d.active(), false)
    d.app.main()
    assert.equal(d.play.input.file, URI)
  }
})

test('a stalled, cancelled or closed transfer ignores late replies', async () => {
  for (const action of ['timeout', 'cancel', 'exit']) {
    const d = pair()
    let resume, reads = 0
    d.read = () => { reads++; return d.audio.buffer }
    d.request = data => new Promise(resolve => { resume = () => resolve(echo(data)) })
    d.app.phone()
    if (action === 'timeout') d.advance(15000)
    if (action === 'cancel') d.app.main()
    if (action === 'exit') d.app.close()
    resume()
    await flush()
    assert.equal(reads, 0)
    assert.equal(d.play, undefined)
    assert.equal(d.active(), false)
    assert.equal(d.lit, false)
    if (action !== 'exit') assert.equal(d.state.phase, 'ready')
  }
})

test('in-flight data cannot trigger the next chunk or playback after cancel and retry', async () => {
  const d = pair()
  const send = d.request
  let resume
  d.request = (data, opts) => data.byteLength === 10 ? send(data, opts)
    : new Promise(resolve => { resume = () => resolve(echo(data)) })
  d.app.phone()
  await flush()
  d.app.main()
  d.request = send
  d.app.phone()
  resume()
  await flush()
  assert.deepEqual(d.requests, [10, 10, 3082, 2938])
  assert.equal(d.play.input.file, 'data://mic-return.opus')
})

test('audio throughput excludes phone waits and ignores invalid intervals', () => {
  assert.equal(transferRate(1750, 4500, 4000), 3.5)
  assert.equal(transferRate(1750, 500), 3.5)
  assert.equal(transferRate(1750, 500, 501), 0)
  assert.equal(transferRate(1750, 0), 0)
  assert.equal(transferRate(1750, -500), 0)
})

test('Ask Muse shows elapsed time during connection and clears on cancel', () => {
  const d = rig()
  d.ready()
  d.request = () => new Promise(() => {})
  d.app.muse()
  d.advance(1200)
  assert.equal(d.state.elapsedMs, 1200)
  assert.equal(d.state.stage, 'Connecting')
  d.app.main()
  assert.equal(d.state.phase, 'ready')
  assert.equal(d.state.timing, null)
  assert.equal(d.state.elapsedMs, 0)
})

test('cancelling a live recording discards it without sending even on a late STOP', () => {
  const d = rig()
  let requests=0
  d.request = () => { requests++ }
  d.app.main()
  d.rec.emit('START',true)
  d.advance(900)
  d.file=7000
  d.app.remove()
  d.rec.emit('STOP')
  d.advance(500)
  assert.equal(requests,0)
  assert.equal(d.state.phase,'idle')
  assert.equal(d.file,0)
})

test('one automatic attempt per stable clip and no resend after a link failure', async () => {
  const d = rig()
  let calls=0
  d.request = async () => { calls++;return {error:'Link lost'} }
  d.app.main()
  d.rec.emit('START',true)
  d.advance(1000)
  d.app.main()
  d.file=120
  d.rec.emit('STOP')
  d.file=3000
  d.advance(100)
  assert.equal(calls,0)
  d.advance(100)
  await flush()
  d.rec.emit('STOP')
  d.advance(500)
  assert.equal(calls,1)
  assert.equal(d.state.error,'Link lost')
  assert.equal(d.state.phase,'ready')
})

test('a stopped decoder can be reused and a failed re-prepare retries once locally', () => {
  const d=rig()
  d.ready()
  d.app.main()
  const first=d.play
  first.emit('PREPARE',true)
  first.emit('COMPLETE')
  d.app.main()
  assert.equal(d.play,first)
  first.emit('PREPARE',false)
  assert.notEqual(d.play,first)
  first.emit('COMPLETE')
  assert.equal(d.state.phase,'loading')
  d.play.emit('PREPARE',true)
  assert.equal(d.play.starts,1)
  d.play.emit('COMPLETE')
  assert.equal(d.state.phase,'ready')
})

test('Done and Cancel leave one stopped recorder usable without duplicate callbacks', () => {
  const d=rig()
  const mic=device()
  let creates=0, listeners=0
  d.recorder=()=> (++creates===1 ? (d.rec=mic) : null)
  const listen=mic.addEventListener.bind(mic)
  mic.addEventListener=(event,fn)=>{ listeners++; listen(event,fn) }
  d.ready()
  d.app.remove()
  assert.equal(d.file,0)
  d.start()
  assert.equal(d.state.phase, 'recording')
  d.app.remove()
  assert.equal(d.state.phase, 'idle')
  d.ready()
  assert.equal(creates,1)
  assert.equal(listeners,2)
  assert.equal(mic.starts,3)
  assert.equal(mic.stops,3)
  d.app.close()
  assert.equal(d.file,0)
})

test('launcher has the Muse name, unchanged app ID and a 124px transparent PNG', async () => {
  const {readFileSync} = await import('node:fs')
  const config = JSON.parse(readFileSync(new URL('../app.json',import.meta.url)))
  assert.equal(config.app.appId,1074936)
  assert.equal(config.app.appName,'Muse')
  assert.equal(config.i18n['en-US'].appName,'Muse')
  const png=readFileSync(new URL('../assets/active-3-premium/'+config.app.icon,import.meta.url))
  assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a')
  assert.equal(png.readUInt32BE(16),124)
  assert.equal(png.readUInt32BE(20),124)
  assert.equal(png[25],6)
})

test('only completed downloads can play, including long answers and legacy multi-file replies',async()=>{
  for (const mode of ['complete','cancel','short write','legacy','stall','no start','long','timeout','missing']) {
    const d=pair(),saved=[],files=new Map()
    let gets=0,release,cancels=0,cleanups=0
    const every=d.every,stop=d.cancel
    d.every=(fn,delay)=>{
      if (delay===100) return every(fn,delay)
      queueMicrotask(fn)
      return 99
    }
    d.cancel=id=>{if (id!==99) stop(id)}
    d.writePart=(path,data)=>files.set(path,data.byteLength)
    d.writeVoice=data=>saved.push(...new Uint8Array(data))
    d.appendVoice=(data,at)=>{
      assert.equal(saved.length,at)
      saved.push(...new Uint8Array(data))
      if (mode==='short write' && gets===9) saved.pop()
    }
    d.eraseReply=()=>{cleanups++;saved.length=0;files.clear()}
    d.size=path=>path==='muse-reply.opus'?saved.length:files.get(path)||d.file
    const count=mode==='long'?170:9
    d.request=async msg=>{
      if (msg.op==='start') { assert.equal(msg.growing,true); return {ready:true} }
      if (msg.op==='put') return msg.at===7800 ? {waiting:true} : {next:msg.at+msg.chunk.length}
      if (msg.op==='cancel') { cancels++;return {} }
      const part=gets++
      if (part) await new Promise(resolve=>{release=resolve})
      const chunk=Buffer.alloc(3,part).toString('base64')
      return {ms:1600,chunk,at:0,total:chunk.length,part,more:part<count-1,growing:mode!=='legacy'}
    }
    d.app.muse()
    await flush()
    for (let i=1;i<count;i++) {
      assert.equal(d.state.phase,'voice')
      assert.equal(d.state.stage,'Receiving')
      assert.equal(d.state.timing.downloadedMs,i*1600)
      assert.equal(d.state.progress,-1)
      assert.equal(d.play,undefined)
      assert.equal(d.state.voice,false)
      d.advance(1600)
      if (i===count-1 && mode==='cancel') d.app.main()
      if (i===count-1 && mode==='timeout') d.advance(16000)
      release()
      await flush()
    }
    if (['cancel','short write','timeout'].includes(mode)) {
      assert.equal(cancels,1)
      assert.equal(cleanups,1)
      assert.equal(saved.length,0)
      assert.equal(d.state.voice,false)
      assert.equal(d.state.phase,'ready')
      assert.equal(d.play,undefined)
      assert.equal(d.file,6000)
      d.app.close()
      continue
    }
    assert.equal(d.state.phase,'loading')
    assert.equal(d.state.timing.totalMs,(count-1)*1600)
    if (mode==='legacy') {
      assert.equal(files.size,count)
      for (let i=0;i<count;i++) {
        assert.equal(d.play.input.file,'data://muse-voice-'+i+'.opus')
        d.play.emit('PREPARE',true)
        d.play.emit('COMPLETE')
      }
      assert.equal(d.state.phase,'ready')
      d.app.close()
      continue
    }
    assert.deepEqual(saved,Array.from({length:count*3},(_,i)=>Math.floor(i/3)))
    assert.equal(files.size,0)
    assert.equal(d.state.duration,count*1600)
    assert.equal(d.play.input.file,'data://muse-reply.opus')
    d.play.silent=mode==='no start'
    d.play.emit('PREPARE',true)
    if (mode==='no start') {
      assert.equal(d.state.phase,'loading')
      d.advance(4000)
      d.play.silent=false
    } else if (mode==='stall') {
      d.advance(3300)
      d.play.emit('PROGRESS')
      d.advance(2800)
    } else {
      assert.equal(d.state.phase,'playing')
      d.advance(count*1600)
      d.play.emit('COMPLETE')
    }
    assert.equal(d.state.phase,'ready')
    if (mode==='stall' || mode==='no start') assert.equal(d.state.error,'Use Replay')
    assert.equal(d.play.starts,1)
    if (mode==='missing') saved.pop()
    d.app.main()
    if (mode==='missing') {
      assert.equal(d.state.error,'Reply missing')
      assert.equal(d.play.starts,1)
    } else {
      d.play.emit('PREPARE',true)
      assert.equal(d.play.starts,2)
      assert.equal(d.play.input.file,'data://muse-reply.opus')
      d.play.emit('COMPLETE')
      assert.equal(d.state.phase,'ready')
    }
    assert.equal(gets,count)
    d.app.close()
  }
})

test('early playback defaults on, plays the tail once and never promotes a broken or cancelled response',async()=>{
  const {phoneRequest,phoneResponse}=await import('../lib/audio-wire.js')
  const {checksum,VOICE_FILE,partFile}=await import('../lib/voice.js')
  for(const mode of ['fast','wait','cancel','bad first','bad ending','missing','stop','timeout']) {
    const d=rig(), files=new Map(), telemetry=[]
    d.ready()
    let release, aborts=0
    d.read=()=>new ArrayBuffer(d.file)
    d.writeVoice=data=>files.set(VOICE_FILE,data.byteLength)
    d.writePart=(file,data)=>files.set(file,data.byteLength)
    d.appendVoice=(data,offset,path)=>{assert.equal(files.get(path),offset);files.set(path,offset+data.byteLength)}
    d.eraseReply=()=>files.clear()
    d.size=path=>path ? files.get(path) : d.file
    d.reportTiming=fields=>telemetry.push(fields)
    d.request=async data=>{
      if(data.op==='start') { assert.equal(data.early,true);return {ready:true,early:true,binary:1} }
      if(data.op==='cancel'){aborts++;return {}}
      const m=phoneRequest(data)
      if(m.op==='put') return phoneResponse(m,m.at ? {waiting:true} : {next:m.chunk.length})
      if(m.part===2) await new Promise(resolve=>{release=resolve})
      const part=m.part, raw=Buffer.alloc(30,part+1)
      const all=part ? Buffer.concat([Buffer.alloc(30,2),raw]) : raw
      const seal=part===1 || (part===2 && mode==='missing') ? undefined :
        {bytes:all.length,crc:((part===0 && mode==='bad first') || (part===2 && mode==='bad ending')) ? 12 : checksum(0,all)}
      return phoneResponse(m,{at:0,part,ms:part===0?4600:1600,more:part!==2,growing:true,
        rawSize:raw.length,chunk:raw.toString('base64'),seal})
    }
    d.app.muse()
    await flush()
    if(mode==='bad first'){
      assert.equal(d.state.error,'Reply damaged')
      assert.equal(d.play,undefined)
      continue
    }
    assert.equal(d.state.phase,'loading',mode)
    const player=d.play
    assert.equal(player.input.file,'data://'+VOICE_FILE)
    player.emit('PREPARE',true)
    assert.equal(d.state.phase,'playing')
    if(mode==='cancel') d.app.main()
    if(mode==='timeout') d.advance(16000)
    if(mode==='stop') player.emit('STOP')
    if(mode==='wait') {
      player.emit('COMPLETE')
      assert.equal(d.state.stage,'Buffering')
    }
    release()
    await flush()
    if(!['fast','wait'].includes(mode)) {
      assert.equal(d.state.phase,'ready',mode)
      assert.equal(d.state.voice,false,mode)
      assert.equal(aborts,1,mode)
      assert.equal(files.size,0,mode)
      continue
    }
    if(mode==='fast'){
      assert.equal(d.state.phase,'playing')
      assert.equal(player.starts,1)
      player.emit('COMPLETE')
    }
    assert.equal(player.input.file,'data://'+partFile(0))
    player.emit('PREPARE',true)
    player.emit('COMPLETE')
    assert.equal(d.state.phase,'ready')
    assert.equal(telemetry.length,1)
    d.app.main()
    assert.equal(player.input.file,'data://'+VOICE_FILE)
    player.emit('PREPARE',true)
    player.emit('COMPLETE')
    assert.equal(player.input.file,'data://'+partFile(0))
    d.app.close()
  }
})

test('short search responses play before results, queue in order and replay once even with no follow-up',async()=>{
  const {phoneRequest,phoneResponse}=await import('../lib/audio-wire.js')
  const {checksum,VOICE_FILE,partFile}=await import('../lib/voice.js')
  for (const mode of ['waiting','queued','finished','finishBeforeComplete']) {
    const d=rig(), files=new Map(), telemetry=[]
    d.ready()
    let release, pulses=0
    d.prompt=()=>pulses++
    d.read=()=>new ArrayBuffer(d.file)
    d.writeVoice=data=>files.set(VOICE_FILE,data.byteLength)
    d.writePart=(file,data)=>files.set(file,data.byteLength)
    d.appendVoice=()=>assert.fail('one batch per response')
    d.eraseReply=()=>files.clear()
    d.size=path=>path ? files.get(path) : d.file
    d.reportTiming=fields=>telemetry.push(fields)
    const only=mode.startsWith('finish')
    d.request=async data=>{
      if(data.op==='start') { assert.equal(data.multi,true);return {ready:true,early:true,multi:true,binary:1} }
      const m=phoneRequest(data)
      if(m.op==='put') return phoneResponse(m,m.at ? {waiting:true} : {next:m.chunk.length})
      const part=m.part,raw=Buffer.alloc(30,part+1)
      if(part) await new Promise(resolve=>{release=resolve})
      if(only && part===1) return phoneResponse(m,{finished:true,relayMs:3400,followUp:true})
      return phoneResponse(m,{at:0,part,ms:800,more:part!==2,growing:true,followUp:true,
        rawSize:raw.length,chunk:raw.toString('base64'),seal:{bytes:raw.length,crc:checksum(0,raw),response:part!==2}})
    }
    d.app.muse()
    await flush()
    assert.equal(d.state.phase,'loading')
    const player=d.play
    function start(file) {
      assert.equal(player.input.file,'data://'+file)
      player.emit('PREPARE',true)
      assert.equal(d.state.phase,'playing')
    }
    start(VOICE_FILE)
    assert.equal(pulses,0)
    if(mode==='waiting'||mode==='finished') {
      player.emit('COMPLETE')
      assert.equal(d.state.stage,'Muse working')
    }
    release()
    await flush()
    if(mode==='queued'||mode==='finishBeforeComplete') {
      assert.equal(player.starts,1)
      player.emit('COMPLETE')
    }
    if(!only) {
      start(partFile(0))
      release()
      await flush()
      player.emit('COMPLETE')
      start(partFile(1))
      assert.equal(pulses,0)
      player.emit('COMPLETE')
    }
    assert.equal(d.state.phase,'ready')
    assert.equal(telemetry.length,1)
    d.app.main()
    for(const file of (only?[VOICE_FILE]:[VOICE_FILE,partFile(0),partFile(1)])) {
      start(file)
      player.emit('COMPLETE')
    }
    assert.equal(d.state.phase,'ready')
    assert.equal(player.starts,only?2:6)
    assert.equal(pulses,1)
    assert.equal(d.state.yourTurn,true)
    assert.equal(telemetry.length,1)
    d.app.close()
  }
})

test('recording probe needs timely complete packets matching the closed file',()=>{
  const data=new Uint8Array(2000)
  for(let i=0;i<data.length;i+=10) { data[i+3]=2; data[i+8]=8 }
  let size=0
  const io={size:()=>size,readChunk:(at,n)=>data.slice(at,at+n)}
  const a=micProbe(io), stalled=micProbe(io), locked=micProbe({...io,readChunk(){throw Error()}})
  for (let i=1;i<=8;i++) {
    size=250*i
    a.sample(i*500)
    if (i===8) stalled.sample(i*500)
    locked.sample(i*500)
  }
  assert.equal(a.result(4000),'Mic live')
  assert.equal(a.result(2000),'')
  assert.equal(locked.result(4000),'Mic buffered')
  assert.equal(stalled.result(4000),'Mic buffered')
  data[9]^=1
  assert.equal(a.result(4000),'Mic changed')
})

test('Active plays already downloaded neighbours once, replays locally and keeps originals on failure', async()=>{
  const {phoneRequest,phoneResponse}=await import('../lib/audio-wire.js')
  const {checksum,VOICE_FILE,partFile}=await import('../lib/voice.js')
  const {PLAY_FILE,NEXT_FILE}=await import('../lib/session.js')
  for (const mode of ['large','short read','damaged copy','long','short','speech','response','late','starved','storage','prepare','reject','corrupt','close','stop']) {
    const d=rig(true), files=new Map(), player=device()
    const reports=[]
    d.reportTiming=r=>reports.push(r)
    let resume, creates=0
    d.ready()
    d.player=()=>{ creates++; return player }
    d.read=path=>path ? files.get(path) : new ArrayBuffer(d.file)
    d.writeVoice=data=>files.set(VOICE_FILE,data)
    d.writePart=(path,data)=>{
      if (mode==='storage' && path===PLAY_FILE) throw Error('Full')
      files.set(path,data)
    }
    d.appendVoice=()=>assert.fail('one verified batch per file')
    d.eraseReply=()=>files.clear()
    d.size=path=>path ? files.get(path)?.byteLength || 0 : d.file
    const large=['large','short read','damaged copy'].includes(mode)
    const raw=[1,2,3].map(k=>Buffer.concat(Array.from({length:large?1000:110},()=>Buffer.from([0,0,0,1,0,0,0,0,k]))))
    d.request=async data=>{
      if (data.op==='start') {
        assert.equal(data.smooth,1)
        return {ready:true,early:true,multi:true,binary:1}
      }
      if (data.op==='cancel') return {}
      const m=phoneRequest(data)
      if (m.op==='put') return phoneResponse(m,m.at ? {waiting:true} : {next:m.chunk.length})
      const i=m.part, bytes=raw[i]
      if (i===2 && !m.at) await new Promise(resolve=>{resume=resolve})
      const crc=mode==='corrupt' && i===2 ? 1 : checksum(0,bytes)
      const response=mode==='response' && i===0
      return phoneResponse(m,{at:m.at,part:i,ms:2200,more:i!==2,growing:true,rawSize:bytes.length,
        chunk:bytes.toString('base64').slice(m.at,m.at+m.limit),seal:{bytes:bytes.length,crc,response,join:!response && i<2,longPause:mode!=='short' && mode!=='speech',noTrim:mode==='speech' && i<2}})
    }
    d.app.muse()
    await flush()
    function start(file) {
      assert.equal(player.input.file,'data://'+file,mode)
      player.emit('PREPARE',true)
      assert.equal(d.state.phase,'playing',mode)
    }
    start(VOICE_FILE)
    if (mode==='late') {
      player.emit('COMPLETE')
      start(PLAY_FILE)
      assert.deepEqual(Buffer.from(files.get(PLAY_FILE)),raw[1].subarray(45))
    }
    if (mode==='starved') {
      player.emit('COMPLETE')
      start(PLAY_FILE)
      player.emit('COMPLETE')
      assert.equal(d.state.stage,'Buffering')
      d.advance(2400)
    }
    resume()
    await flush()
    if (mode==='starved') {
      assert.equal(reports.length,1)
      assert.equal(reports[0].rx.batches,3)
      d.advance(100)
      start(PLAY_FILE)
      assert.equal(reports.length,2)
      const sample=reports[1].playback
      assert.equal(sample.maxGapMs,2500)
      assert.equal(sample.totalWaitMs,2400)
      assert.equal(sample.totalSwitchMs,100)
      assert.equal(sample.switches,2)
      assert.deepEqual(sample.edges[1],[2100,2100,2400,100,0])
      player.emit('COMPLETE')
      d.app.close()
      assert.equal(reports.length,2)
      continue
    }
    if (mode==='corrupt') {
      assert.equal(d.state.error,'Reply damaged')
      d.app.close()
      continue
    }
    assert.equal(creates,1)
    const path=mode==='late' ? NEXT_FILE : PLAY_FILE
    if (mode!=='storage') assert.ok(files.has(path),'staged before COMPLETE')
    if (mode==='late') assert.deepEqual(Buffer.from(files.get(PLAY_FILE)),raw[1].subarray(45))
    player.emit('COMPLETE')
    if (mode==='prepare') player.emit('PREPARE',false)
    if (mode==='reject') {
      const old=player.start
      player.start=()=>false
      player.emit('PREPARE',true)
      player.start=old
    }
    if (['storage','prepare','reject'].includes(mode)) {
      start(partFile(0))
      player.emit('COMPLETE')
      start(partFile(1))
    } else {
      d.advance(100)
      start(path)
      const joined=mode==='late' ? raw[2].subarray(45) :
        Buffer.concat([raw[1].subarray(mode==='response' || mode==='speech'?0:mode==='short'?18:45),raw[2]])
      assert.deepEqual(Buffer.from(files.get(path)),joined)
      assert.match(d.state.timing.player,/100 ms$/)
      if (mode==='close' || mode==='stop') {
        if (mode==='close') d.app.close()
        else d.app.main()
        player.emit('COMPLETE')
        assert.equal(player.starts,2)
        continue
      }
    }
    player.emit('COMPLETE')
    assert.equal(d.state.phase,'ready')
    assert.equal(creates,1)
    assert.deepEqual(Buffer.from(files.get(VOICE_FILE)),raw[0])
    assert.deepEqual(Buffer.from(files.get(partFile(0))),raw[1])
    assert.deepEqual(Buffer.from(files.get(partFile(1))),raw[2])
    if (large) {
      d.request=()=>assert.fail('Replay must stay local')
      d.readChunk=(pos,n,path)=>{
        assert.ok(n<=4096)
        const data=files.get(path).slice(pos,pos+n)
        if (path===PLAY_FILE && mode==='short read') return data.slice(1)
        if (path===PLAY_FILE && mode==='damaged copy') new Uint8Array(data)[0]^=1
        return data
      }
      d.appendVoice=(data,offset,path)=>{
        assert.equal(path,PLAY_FILE)
        assert.equal(files.get(path).byteLength,offset)
        files.set(path,Uint8Array.from(Buffer.concat([Buffer.from(files.get(path)),Buffer.from(data)])).buffer)
      }
      d.app.main()
      if (mode==='large') {
        start(PLAY_FILE)
        assert.deepEqual(Buffer.from(files.get(PLAY_FILE)),Buffer.concat(raw))
        player.emit('COMPLETE')
        assert.equal(d.state.phase,'ready')
        assert.equal(d.state.timing.player,'Joined 2')
      } else start(VOICE_FILE)
      assert.equal(reports.length,2)
    }
    if (mode==='long' || mode==='short' || mode==='speech' || mode==='late') {
      d.request=()=>assert.fail('local Replay')
      d.app.main()
      start(PLAY_FILE)
      assert.deepEqual(Buffer.from(files.get(PLAY_FILE)),Buffer.concat(raw))
      player.emit('COMPLETE')
      assert.equal(d.state.phase,'ready')
      assert.equal(d.state.timing.player,'Joined 2')
      assert.equal(reports.length,2)
      assert.equal(reports[1].playback.totalWaitMs,0)
      assert.equal(reports[1].playback.joined,mode==='late'?0:1)
      assert.equal(reports[1].playback.totalSwitchMs,100)
      assert.equal(creates,1)
    }
    d.app.close()
  }
})

test('Active opens Home silently and never records on a late, cancelled or failed link check',async()=>{
  for (const mode of ['idle','quick','cancel','late','close','offline','setup','manual']) {
    let resolve, probes=0, setup=0
    const d=rig(true,{
      checkLink(){probes++;return new Promise(f=>{resolve=f})},
      showSetup(){setup++}
    })
    assert.equal(d.state.phase,'idle')
    assert.equal(d.lit,false)
    if (mode==='manual') d.app.muse()
    else if (mode!=='idle') {
      d.app.main()
      assert.equal(d.state.phase,'linking')
      d.advance(300)
      if (mode==='cancel') d.app.main()
      if (mode==='late') d.advance(1800)
      if (mode==='close') d.app.close()
    }
    assert.equal(d.rec,undefined)
    resolve({step:mode==='offline'?undefined:mode==='setup'?'computer':'ready'})
    await flush()
    assert.equal(probes,1)
    assert.equal(setup,mode==='manual'||mode==='setup'?1:0)
    assert.equal(d.rec?.starts||0,mode==='quick'?1:0)
    if (mode==='late'||mode==='idle'||mode==='offline') {
      assert.equal(d.state.phase,'idle')
      d.app.main()
      if (mode==='offline') {
        assert.equal(probes,2)
        resolve({step:'ready'})
        await flush()
      }
      assert.equal(d.rec.starts,1)
    }
    d.app.close()
  }
})
