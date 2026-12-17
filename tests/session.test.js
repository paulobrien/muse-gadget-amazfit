import { test } from 'node:test'
import assert from 'node:assert/strict'
import { transferRate } from '../lib/voice.js'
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

function rig() {
  let ms = 0, interval = null
  const d = {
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
    start() { d.app.testMic(); d.rec.emit('START', true) },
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
  d.app.testMic()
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
  d.app.testMic()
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
  assert.deepEqual(manifest.permissions, ['device:os.mic', 'data:os.device.info'])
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
    if (mode==='stall' || mode==='no start') assert.equal(d.state.error,'Use Play reply')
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

function activeFile(d) {
  const samples=[]
  d.readChunk=(at,n)=>Uint8Array.from(samples.slice(at,at+n)).buffer
  d.start()
  assert.equal(d.state.autoEnabled,true)
  return (active,ms,toc=104)=>{
    for (let i=0;i<ms;i+=100) {
      for (let j=0;j<5;j++) samples.push(0,0,0,3,0,0,0,0,toc,active?128:0,0)
      d.file=samples.length
      d.advance(100)
    }
  }
}

test('voice activity requires speech then 1.6 seconds of fresh quiet, with manual stop retained',()=>{
  const d=rig(), feed=activeFile(d)
  feed(false,2600)
  feed(true,200)
  feed(false,1800)
  assert.equal(d.rec.stops,0)
  feed(true,600)
  feed(false,1400)
  assert.equal(d.state.auto,'Auto • pausing')
  feed(true,200)
  feed(false,1400)
  assert.equal(d.state.phase,'recording')
  feed(false,200)
  assert.equal(d.rec.stops,1)
  assert.equal(d.state.phase,'saving')
  d.rec.emit('STOP')
  d.advance(200)
  assert.equal(d.state.phase,'ready')
  d.app.remove()
  d.start()
  assert.equal(d.state.autoEnabled,true)
  d.app.toggleAuto()
  assert.equal(d.state.autoEnabled,false)
  d.app.main()
  assert.equal(d.state.phase,'saving')
  assert.equal(d.rec.stops,2)
})

test('locked, stale, invalid, stereo, multi-frame and CELT inputs never auto-stop',()=>{
  for (const input of ['locked','late','unreadable',128,108,105,'bad']) {
    const d=rig(), feed=activeFile(d)
    feed(true,600)
    if (input==='late') d.advance(2800)
    else {
      if (input==='locked') d.readChunk=()=>{throw Error()}
      if (input==='unreadable') d.readChunk=()=>new ArrayBuffer(1)
      if (input==='bad') d.readChunk=(_,n)=>new Uint8Array(n).buffer
      feed(false,2400,typeof input==='number'?input:104)
    }
    assert.equal(d.rec.stops,0)
    const issue={late:'stalled',locked:'locked',unreadable:'read failed'}[input]
    assert.equal(d.state.autoEnabled,!!issue)
    assert.equal(d.state.auto,issue ? 'Waiting • '+issue : 'Stop • '+(input==='bad'?'packet size':'Opus mode'))
    d.app.main()
    assert.equal(d.rec.stops,1)
  }
})

test('disabling Auto or cancelling never submits a recording',()=>{
  const d=rig(), feed=activeFile(d)
  feed(true,600)
  d.app.toggleAuto()
  feed(false,3000)
  assert.equal(d.state.phase,'recording')
  d.app.remove()
  assert.equal(d.state.phase,'idle')
  assert.equal(d.file,0)
})

test('normal speech starts in Auto, empty files keep probing and a new take resets Auto',()=>{
  const d=rig()
  d.app.main()
  d.rec.emit('START',true)
  assert.equal(d.state.localOnly,false)
  assert.equal(d.state.autoEnabled,true)
  d.advance(2800)
  assert.equal(d.state.auto,'Waiting • empty')
  assert.equal(d.state.autoEnabled,true)
  assert.equal(d.rec.stops,0)
  d.app.remove()
  d.app.main()
  d.rec.emit('START',true)
  assert.equal(d.state.autoEnabled,true)
  d.app.main()
  assert.equal(d.state.phase,'saving')
})

test('a temporary lock recovers and a 40 ms SILK packet checks both activity flags',()=>{
  const d=rig(), data=[]
  d.readChunk=(at,n)=>{
    if (data.length<100) throw Error()
    return Uint8Array.from(data.slice(at,at+n)).buffer
  }
  d.start()
  for (let i=0;i<12;i++) {
    for (let j=0;j<5;j++) data.push(0,0,0,3,0,0,0,0,80,i<4?64:0,0)
    d.file=data.length
    d.advance(200)
    if (i<11) assert.equal(d.rec.stops,0)
  }
  assert.equal(d.rec.stops,1)
})

test('Auto reads a growing file even when its directory entry shows zero bytes',()=>{
  const d=rig(), data=[]
  d.peekRecording=(at,limit)=>Uint8Array.from(data.slice(at,at+limit))
  d.start()
  for (let step=0;step<11;step++) {
    for(let j=0;j<10;j++) data.push(0,0,0,3,0,0,0,0,104,step<3?128:0,0)
    d.advance(200)
    if(step<10) assert.equal(d.rec.stops,0)
  }
  assert.equal(d.rec.stops,1)
  assert.equal(d.state.phase,'saving')
  d.file=data.length
  d.rec.emit('STOP')
  d.advance(200)
  assert.equal(d.state.phase,'ready')
})

test('late first flush recovers after 2.4 s, Test mic preserves the pre-stop diagnostic',()=>{
  const d=rig(), data=[]
  d.peekRecording=(at,n)=>Uint8Array.from(data.slice(at,at+n))
  d.start()
  d.advance(3000)
  assert.equal(d.state.auto,'Waiting • empty')
  for (let i=0;i<26;i++) {
    const frames=i===0?155:5
    for(let j=0;j<frames;j++) data.push(0,0,0,3,0,0,0,0,104,i<10?128:0,0)
    d.advance(100)
  }
  assert.equal(d.rec.stops,1)
  d.file=data.length
  d.rec.emit('STOP')
  d.advance(200)
  assert.equal(d.state.phase,'ready')
  assert.equal(d.state.micInfo,'Auto stop • 0.0s lag')
})

test('empty, failed and unavailable live files remain manual until stop, no diagnostic leaks to next turn',()=>{
  for (const outcome of ['No live bytes','Live read failed','No access while live']) {
    const d=rig()
    let probes=0
    d.peekRecording=()=>{
      probes++
      if(outcome==='Live read failed') throw Error('Live read failed')
      if(outcome==='No access while live') throw Error('Recording unavailable')
      return new Uint8Array(0)
    }
    d.start()
    d.advance(9000)
    assert.ok(probes>12 && probes<23)
    assert.equal(d.rec.stops,0)
    d.app.main()
    d.file=3000
    d.rec.emit('STOP')
    d.advance(100)
    assert.equal(d.state.micInfo,outcome)
    d.app.remove()
    d.start()
    assert.equal(d.state.micInfo,'')
    d.app.close()
  }
})

test('Test mic reports stop-time lag after a frozen 120 ms live prefix',()=>{
  const d=rig()
  const file=new Uint8Array(157*110)
  for(let n=0;n<157;n++) file.set([0,0,0,102,0,0,0,n,88,n>=10 && n<85 ? 224 : 0],n*110)
  d.peekRecording=(at,n)=>file.slice(at,Math.min(220,at+n))
  d.read=()=>file.slice(0,d.file)
  d.start()
  d.advance(9900)
  assert.equal(d.rec.stops,0)
  d.app.main()
  d.file=file.length
  d.rec.emit('STOP')
  d.advance(200)
  assert.equal(d.state.phase,'ready')
  assert.equal(d.state.micInfo,'Stalled • 9.8s lag')
  assert.deepEqual(d.state.micCheck,{audio:9420,active:4500,live:120,liveActive:0,
    toc:88,match:true,mode:'Range',visible:0})
  d.app.remove()
  assert.equal(d.state.micCheck,null)
  d.app.close()
})
