import { startVoice, transferRate, VOICE_FILE, partFile } from './voice.js'
import { startBridge, RETURN_FILE } from './bridge.js'

// The recorder, decoder and file all belong to one foreground page.
export const FILE = 'mic-check.opus'
export const URI = 'data://' + FILE
export const LIMIT = 30000
const WAIT = 4000
const BUFFER_MS = 6400

export function createSession(io, render) {
  let phase = 'idle'
  let alive = true
  let handle = null
  let recorder = null, startEvent = false
  let replayPlayer = null, reusing = false
  let localOnly = false
  let starting=false, lastProgress=null
  let canPoll = false
  let stopEvent = false
  let timer = null
  let started = 0
  let ticks = 0
  let duration = 0
  let bytes = 0
  let previousSize = 0
  let error = ''
  let voice = null, stage = '', code = ''
  let verified = false
  let progress = -1
  let stopTransfer = null
  let lastReply = 0
  let timing = null

  const elapsed = () => Math.max(ticks * 100, io.now() - started)
  function draw() {
    if (!alive) return
    const length = voice ? voice.ms : duration
    const time = phase === 'recording' ? Math.min(elapsed(), LIMIT)
      : phase === 'playing' ? Math.min(elapsed()+(voice && voice.resume || 0), length) : length
    render({ phase, time, timing, localOnly, elapsedMs: timing && timing.totalMs == null ? elapsed() : 0, duration:length, bytes, error, verified, progress, stage, code, voice:!!voice })
  }

  function transition(next, message) {
    if (timer !== null) io.cancel(timer)
    timer = null
    phase = next
    error = message || ''
    started = io.now()
    ticks = 0
    const busy = ['arming', 'recording', 'saving', 'loading', 'playing', 'bridge', 'voice'].includes(next)
    if (busy) timer = io.every(tick, 100)
    io.awake(busy)
    draw()
  }

  function stopMedia() {
    const old = handle
    handle = null // stop() can synchronously raise STOP or COMPLETE
    if (old) {
      try { old.stop() } catch (_) {
        handle = old
        return false
      }
    }
    return true
  }

  function clear(message) {
    // Drop failed or unconfirmed starts so their callbacks cannot affect a later take.
    const discardRecorder = phase === 'arming' || (phase === 'recording' && !!message)
    if (!stopMedia()) return transition('stopping', 'Stop failed')
    verified = false
    progress = -1
    if (discardRecorder) recorder = null
    voice = timing = null
    localOnly = false
    stage = code = ''
    duration = bytes = 0
    if (!io.erase()) return transition('blocked', 'Cleanup failed')
    transition('idle', message)
  }

  function record(test = false) {
    localOnly = test
    if (!io.erase()) return transition('blocked', 'Cleanup failed')
    code = ''
    transition('arming')
    let failure = 'Mic create error'
    try {
      // Some Zepp builds expose just one recorder per page. Keep it stopped
      // between takes, reapply the output path and bind its events only once.
      const rec = recorder || io.recorder()
      if (!rec) return clear('No recorder')
      if (io.opus == null) return clear('No Opus codec')
      handle = rec
      failure = 'Opus setup error'
      rec.setFormat(io.opus, { target_file: URI })
      if (!recorder) {
        bindRecorder(rec)
        recorder = rec
      }
      failure = 'Mic start error'
      if (rec.start() === false) return clear('Start rejected')
      if (!startEvent && !canPoll && phase === 'arming') transition('recording')
    } catch (err) {
      if (failure === 'Opus setup error') handle = null
      const reason = String((err && err.message) || err || '')
      const denied = /permission|denied|not authorized/i.test(reason)
      if (!denied) console.log('[Muse]', failure, reason.slice(0, 80))
      clear(denied ? 'Mic denied' : failure)
    }
  }

  function bindRecorder(rec) {
    // Some versions expose only the basic setFormat/start/stop API.
    // Use each event independently, then fall back to status or file checks.
    function listen(name, fn) {
      try {
        if (!rec.event || rec.event[name] == null) return false
        rec.addEventListener(rec.event[name], fn)
        return true
      } catch (_) { return false }
    }
    canPoll = false
    try {
      canPoll = !!rec.state && rec.state.RECORDING != null &&
        rec.state.IDLE != null && typeof rec.getStatus === 'function'
    } catch (_) {}
    startEvent = listen('START', ok => {
      if (!alive || handle !== rec || phase !== 'arming') return
      if (ok === false) return clear('Start rejected')
      if (ok || !canPoll) transition('recording')
    })
    stopEvent = listen('STOP', () => {
      if (!alive || handle !== rec) return
      handle = null
      if (phase !== 'saving') return clear('Mic stopped')
      checkFile()
    })
  }

  function save() {
    duration = Math.min(elapsed(), LIMIT)
    previousSize = 0
    transition('saving')
    try { handle.stop() } catch (_) { clear('Could not stop') }
  }

  function checkFile() {
    // Some firmware releases finish writing after the stop notification.
    // Require a non-empty file with two equal sizes before sending or enabling Play.
    const size = io.size()
    if (size > 0 && size === previousSize) {
      bytes = size
      handle = null
      if (localOnly) transition('ready')
      else sendClip()
    } else {
      previousSize = size
    }
  }

  // Once a player stops at the initial file length, feed it stable, packet-aligned
  // ranges. Keep the original intact for a single-file replay. No percentage seek.
  function awaitTail(heard,interrupted=false,defer=false) {
    let cursor=interrupted ? {ms:0,bytes:0} : voice.open
    if (!voice.tail) {
      for (const end of voice.marks) {
        if (end.ms>heard+80) break
        if (end.ms>cursor.ms) cursor=end
      }
    }
    voice.resume=cursor.ms
    voice.offset=cursor.bytes
    voice.marks=voice.marks.filter(end=>end.ms>cursor.ms)
    voice.tail=null
    voice.waiting=true
    if (!defer && (voice.complete || voice.ms-cursor.ms>=BUFFER_MS)) return play()
    stage='Buffering'
    lastReply=0
    progress=Math.min(1,(voice.ms-cursor.ms)/BUFFER_MS)
    transition('voice')
  }

  function prepareTail() {
    // Bound scratch memory even if Bluetooth gets far ahead of the player.
    let end=voice.marks[0]
    if (!end) throw Error('Empty tail')
    for (const mark of voice.marks) {
      if (mark.bytes-voice.offset>49152) break
      end=mark
    }
    const length=end.bytes-voice.offset
    const data=new Uint8Array(length)
    for (let i=0;i<length;i+=1950) {
      const n=Math.min(1950,length-i)
      const block=io.readChunk(voice.offset+i,n,VOICE_FILE)
      if (block.byteLength!==n) throw Error('Short read')
      data.set(new Uint8Array(block),i)
    }
    // Avoid re-opening the same path for consecutive recovery files.
    const path=partFile(voice.slot || 0)
    voice.slot=voice.slot ? 0 : 1
    io.writePart(path,data.buffer)
    voice.tail={path,bytes:length}
    voice.open=end
    voice.waiting=false
  }

  function advanceReply() {
    if (voice && voice.growing) {
      const heard=voice.resume+elapsed()
      if (!voice.complete || (voice.open.ms<voice.ms && (voice.tail || heard+80<voice.ms))) {
        return awaitTail(heard)
      }
      voice.resume=0
      return transition('ready')
    }
    if (!voice || !voice.parts) return transition('ready')
    if (voice.index+1<voice.parts.length) {
      voice.index++
      return play()
    }
    if (stopTransfer) {
      // The next file is still downloading. Do not repeat the previous one.
      stage='Buffering'
      lastReply=0
      progress=-1
      return transition('voice')
    }
    voice.index=0
    transition('ready')
  }

  function finishPlay(message) {
    const stopped = phase === 'playing' && !message ? handle : null
    if (!stopMedia()) return transition('stopping', 'Stop failed')
    replayPlayer = stopped
    if (voice && voice.growing) {
      if (stopTransfer) return cancelBridge(message || 'Stopped')
      voice.resume=0
    }
    if (voice && voice.parts) {
      if (stopTransfer) return cancelBridge(message || 'Stopped')
      voice.index=0
    }
    transition('ready', message)
  }

  function cancelBridge(message) {
    if (stopTransfer) stopTransfer()
    if (voice && (voice.parts || voice.growing)) {
      voice=null
      if (!stopMedia()) return transition('stopping','Stop failed')
    }
    stopTransfer = null
    progress = -1
    timing = null
    transition(bytes ? 'ready' : 'idle', message)
  }

  function muse() {
    if (!alive || (phase !== 'idle' && phase !== 'ready')) return
    sendClip()
  }

  function sendClip() {
    voice = null
    verified = false
    code = ''
    stage = 'Connecting'
    progress = -1
    lastReply = 0
    timing = bytes ? {} : null
    transition('voice')
    const began=io.now()
    const elapsedTransfer=()=>Math.max(0,io.now()-began)
    function updateFile(clip,complete) {
      if (!voice) voice={...clip,resume:0,marks:[]}
      voice.marks.push({ms:clip.ms,bytes:clip.bytes})
      voice.bytes=clip.bytes
      voice.ms=clip.ms
      voice.complete=complete
      if (phase!=='voice') return
      if (voice.replayOnly) {
        if (complete) transition('ready','Use Play reply')
        return
      }
      if (complete || voice.ms-voice.resume>=BUFFER_MS) play()
    }
    function append(clip) {
      if (!voice) voice={parts:[],index:-1}
      voice.parts.push(clip)
      if (phase==='voice') {
        voice.index++
        play()
      }
    }
    const cancel = startVoice(io,bytes,(status,fraction,rate,bufferedMs)=>{
      if (!alive || !timing) return
      if (status === 'Sending') timing.up = rate
      if (status === 'Receiving') timing.down = rate
      if (phase !== 'voice') return
      stage = voice && voice.replayOnly ? 'Saving reply' : bufferedMs==null ? status : 'Buffering'
      lastReply = elapsed()
      progress = bufferedMs==null ? fraction : Math.min(1,(bufferedMs-(voice && voice.resume || 0))/BUFFER_MS)
      if (voice && voice.replayOnly) progress=-1
      draw()
    },(message,reply)=>{
      if (!alive) return
      stopTransfer = null
      if (reply && reply.code) code = reply.code.toUpperCase()
      if (!reply || !reply.bytes) return cancelBridge(message)
      timing.totalMs = elapsedTransfer()
      if (typeof reply.relayMs==='number' && reply.relayMs>=0) timing.relayMs=reply.relayMs
      if (reply.growing) return updateFile(reply,true)
      if (reply.path) return append(reply)
      voice = reply
      play()
    },clip=>{
      if (!alive) return
      if (timing.firstMs==null && (!clip.growing || clip.ms>=BUFFER_MS)) timing.firstMs=elapsedTransfer()
      if (clip.growing) return updateFile(clip,false)
      append(clip)
    },()=>{
      if (!voice || !voice.growing || (phase!=='playing' && phase!=='loading')) return false
      const heard=phase==='playing' ? elapsed() : 0
      const player=handle
      if (!stopMedia()) return false
      replayPlayer=player
      awaitTail(heard,true,true)
      return true
    })
    if (phase === 'voice') stopTransfer = cancel
  }

  function phone() {
    if (!alive || phase !== 'ready') return
    voice = null
    code = ''
    verified = false
    progress = -1
    lastReply = 0
    timing = {}
    let echoAt = 0
    transition('bridge')
    const cancel = startBridge(io, bytes, (received, total) => {
      if (!alive || phase !== 'bridge') return
      lastReply = elapsed()
      if (!received) echoAt = io.now()
      timing.echo = transferRate(received,io.now()-echoAt)
      progress = received / total
      draw()
    }, message => {
      if (!alive || phase !== 'bridge') return
      stopTransfer = null
      if (message) return cancelBridge(message)
      timing.totalMs = elapsed()
      verified = true
      play()
    })
    if (phase === 'bridge') stopTransfer = cancel
  }

  // Volume belongs to the watch. Only an intentional avatar drag calls this.
  // A player obtained before the first reply must also serve that reply.
  function volume(target) {
    if (!alive || phase==='stopping') return null
    try {
      let player = phase==='playing' || phase==='loading' ? handle : replayPlayer
      if (!player) {
        player = io.player()
        if (!player) return null
        bind(player)
        replayPlayer = player
      }
      if (target!==undefined) {
        if (!Number.isInteger(target) || target<0 || target>100) return null
        if (!player.setVolume(target)) return null
      }
      const value=player.getVolume()
      return Number.isFinite(value) && value>=0 && value<=100 ? Math.round(value) : null
    } catch (_) { return null }
  }

  function play(fresh = false) {
    if (voice && voice.parts) {
      const piece=voice.parts[voice.index]
      voice.bytes=piece.bytes
      voice.ms=piece.ms
      voice.path=piece.path
    }
    if (voice && voice.growing) {
      if (phase==='ready') {
        voice.tail=null
        voice.waiting=false
        voice.replayOnly=false
        voice.recovered=false
        voice.resume=0
      }
      if (voice.waiting) {
        try { prepareTail() }
        catch (_) { return finishPlay('Use Play reply') }
      } else if (!voice.tail) voice.open={ms:voice.ms,bytes:voice.bytes}
    }
    const source=voice && (voice.tail || voice)
    const file = source ? (source.path || VOICE_FILE) : verified ? RETURN_FILE : FILE
    if (io.size(file) !== (source ? source.bytes : bytes)) {
      timing = null
      if (voice && (voice.parts || voice.growing)) return cancelBridge('Reply missing')
      if (voice) { voice = null; return transition('ready','Reply missing') }
      if (!verified) return clear('Clip missing')
      verified = false
      return transition('ready', 'Reply missing')
    }
    starting=false
    lastProgress=null
    transition('loading')
    const cached = !fresh && replayPlayer
    reusing = !!cached
    try {
      // Re-prepare the stopped player for a completed clip. Some firmware
      // cannot allocate another player while the first still owns the decoder.
      replayPlayer = null
      const player = cached || io.player()
      if (!player) throw Error('No player')
      handle = player
      if (!cached) bind(player)
      player.setSource(player.source.FILE, { file: 'data://' + file })
      if (player.prepare() === false) throw Error('Cannot prepare')
    } catch (_) {
      if (cached && stopMedia()) return play(true)
      finishPlay('Player unavailable')
    }
  }

  function confirmStart() {
    if (!starting || phase!=='loading') return
    starting=false
    transition('playing')
  }

  // Some players leave the UI running after a buffer underrun. Recover once
  // from the last observed progress, then keep the complete download for replay.
  function stalled() {
    const player=handle
    if (!stopMedia()) return transition('stopping','Stop failed')
    replayPlayer=player
    starting=false
    if (!voice.recovered && !voice.tail && (!voice.complete || voice.open.ms<voice.ms)) {
      voice.recovered=true
      return awaitTail(lastProgress || 0,true)
    }
    voice.replayOnly=true
    if (voice.complete) return transition('ready','Use Play reply')
    stage='Saving reply'
    lastReply=0
    progress=-1
    transition('voice')
  }

  function bind(player) {
    const current = () => alive && handle === player
    player.addEventListener(player.event.PREPARE, ok => {
      if (!current() || phase !== 'loading') return
      if (!ok) {
        if (reusing && stopMedia()) return play(true)
        return finishPlay('Cannot decode')
      }
      try {
        // PREPARE only confirms that a file opened. Wait for actual playback.
        starting=true
        if (player.start() === false) throw Error('Start rejected')
      } catch (_) { finishPlay('Play failed') }
    })
    if (player.event.PROGRESS!=null) {
      try {
        player.addEventListener(player.event.PROGRESS,()=>{
          if (!current()) return
          confirmStart()
          if (phase==='playing') lastProgress=elapsed()
        })
      } catch (_) {}
    }
    player.addEventListener(player.event.COMPLETE, () => {
      if (!current() || (phase !== 'playing' && !(phase==='loading' && starting))) return
      if (!stopMedia()) return transition('stopping','Stop failed')
      replayPlayer = player
      advanceReply()
    })
    player.addEventListener(player.event.PLAY, ok => {
      if (current() && ok===true) return confirmStart()
      if (current() && ok === false) {
        if (reusing && stopMedia()) return play(true)
        finishPlay('Play failed')
      }
    })
    player.addEventListener(player.event.PAUSE, () => {
      if (current()) finishPlay('Interrupted')
    })
    player.addEventListener(player.event.STOP, () => {
      if (current() && phase === 'playing') {
        handle = null
        replayPlayer = player
        advanceReply()
      }
    })
  }

  function tick() {
    if (!alive) return
    // Keep a fallback cutoff if the phone syncs the clock backwards.
    ticks++
    if ((phase==='recording' || phase==='playing') && ticks%100===0) io.awake(true)
    if (phase === 'voice' || phase === 'bridge') {
      if (elapsed() - lastReply >= 15000 || elapsed() >= (phase === 'voice' ? 250000 : 90000)) {
        return cancelBridge(progress < 0 ? 'Open Zepp' : 'Link timed out')
      }
      if (ticks % 100 === 0) io.awake(true)
      if (timing && ticks % 2 === 0) draw()
      return
    }
    if (phase === 'arming') {
      try {
        if (canPoll && handle.getStatus() === handle.state.RECORDING) {
          return transition('recording')
        }
      } catch (_) { /* await START */ }
      if (elapsed() >= WAIT) clear('Mic timed out')
      return
    }
    if (phase === 'recording' && elapsed() >= LIMIT) return save()
    if (phase === 'saving') {
      if (elapsed() >= WAIT) return clear('No audio saved')
      // Fall back if STOP is missed, but never use an active recording.
      if (!handle) checkFile()
      else if (elapsed() >= 300) {
        try {
          if (canPoll ? handle.getStatus() === handle.state.IDLE : !stopEvent) checkFile()
        } catch (_) { /* wait for STOP */ }
      }
      return
    }
    if (phase==='loading' && starting && handle && handle.state) {
      try {
        const active=handle.state.PLAY==null ? handle.state.STARTED : handle.state.PLAY
        if (active!=null && handle.getStatus()===active) return confirmStart()
      } catch (_) {}
    }
    if (phase === 'loading' && elapsed() >= WAIT) {
      if (starting && voice && voice.growing) return stalled()
      if (reusing && stopMedia()) return play(true)
      return finishPlay('Load timed out')
    }
    if (phase === 'playing') {
      if (voice && voice.growing) {
        // Only require periodic events after this firmware has emitted one.
        if (lastProgress!=null && elapsed()-lastProgress>=2800) return stalled()
        if (ticks%5===0 && handle && handle.state && handle.state.STOPPED!=null) {
          let stopped=false
          try { stopped=handle.getStatus()===handle.state.STOPPED } catch (_) {}
          if (stopped) return stalled()
        }
      }
      const length=voice && voice.tail ? voice.open.ms-voice.resume : voice ? voice.ms : duration
      if (elapsed()>=length+3000) return finishPlay('Play timed out')
    }
    if (phase === 'playing' || phase === 'recording') draw()
  }

  return {
    open() { if (alive) clear() },
    phone, muse, volume,
    testMic() { if (alive && phase === 'idle') record(true) },
    main() {
      if (!alive) return
      switch (phase) {
        case 'idle': return record()
        case 'arming': return clear()
        case 'recording': return save()
        case 'ready': return play()
        case 'voice':
        case 'bridge': return cancelBridge('Cancelled')
        case 'loading':
        case 'playing': return finishPlay()
        case 'stopping':
        case 'blocked': return clear()
      }
    },
    remove() {
      if (alive && (phase === 'ready' || phase === 'recording')) clear()
    },
    close() {
      if (!alive) return
      alive = false
      recorder = replayPlayer = null
      if (stopTransfer) stopTransfer()
      stopTransfer = null
      if (timer !== null) io.cancel(timer)
      stopMedia()
      io.awake(false)
      io.erase()
    }
  }
}
