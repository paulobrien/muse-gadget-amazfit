import { activityReader, inspectRecording } from './activity.js'
import { startVoice, transferRate, VOICE_FILE } from './voice.js'
import { startBridge, RETURN_FILE } from './bridge.js'

// The recorder, decoder and file all belong to one foreground page.
export const FILE = 'mic-check.opus'
export const URI = 'data://' + FILE
export const LIMIT = 30000
const WAIT = 4000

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
  let lastReply = 0, lastData = 0
  let timing = null
  let scan=null, auto='', sample={}, micInfo='', micCheck=null

  const elapsed = () => Math.max(ticks * 100, io.now() - started)
  function draw() {
    if (!alive) return
    const length = voice ? voice.ms : duration
    const time = phase === 'recording' ? Math.min(elapsed(), LIMIT)
      : phase === 'playing' ? Math.min(elapsed(), length) : length
    render({ phase, auto, micInfo, micCheck, autoEnabled:!!scan, time, timing, localOnly, elapsedMs: timing && timing.totalMs == null ? elapsed() : 0, duration:length, bytes, error, verified, progress, stage, code, voice:!!voice })
  }

  function transition(next, message) {
    if (timer !== null) io.cancel(timer)
    timer = null
    if (next==='arming' || next==='idle') {
      sample={}
      micCheck=null
      micInfo=''
    }
    scan=next==='recording' ? activityReader(io,0,sample,localOnly) : null
    auto=scan ? 'Checking mic' : ''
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
    // This result stays on the Test mic screen. Snapshot it before STOP
    // makes the completed file readable and invalidates a live-read test.
    duration = Math.min(elapsed(), LIMIT)
    if (localOnly) {
      if (auto.startsWith('Stop •')) micInfo='Live • '+auto.slice(7)
      else if (!scan) micInfo='Auto off'
      else if (sample.audio!=null) {
        const delay=Math.max(0,duration-sample.audio)
        const lag=(delay/1000).toFixed(1)+'s'
        const quiet=((sample.longest || 0)/1000).toFixed(1)+'s'
        micInfo=sample.stopped ? 'Auto stop • '+lag+' lag'
          : duration-sample.lastData>=1200 ? 'Stalled • '+lag+' lag'
          : delay>1200 ? 'Audio delayed '+lag
          : !sample.seen ? 'Low activity • '+lag+' lag'
          : 'Lag '+lag+' • Quiet '+quiet
      }
      else if (sample.first!=null) micInfo='Live '+(sample.first/1000).toFixed(1)+'s • '+sample.updates+' reads'
      else if (sample.issue==='locked') micInfo='No access while live'
      else if (sample.issue==='read error' || sample.issue==='read failed') micInfo='Live read failed'
      else if (sample.issue) micInfo='No live bytes'
      else micInfo='No live check'
    }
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
      if (localOnly) {
        micCheck=inspectRecording(io,size,sample)
        if (micCheck && micCheck.match===false) micInfo='Live data changed'
        transition('ready')
      } else sendClip()
    } else {
      previousSize = size
    }
  }

  function advanceReply() {
    if (voice && voice.parts) {
      if (++voice.index<voice.parts.length) return play()
      voice.index=0
    }
    transition('ready')
  }

  function finishPlay(message) {
    const stopped = phase === 'playing' && !message ? handle : null
    if (!stopMedia()) return transition('stopping', 'Stop failed')
    replayPlayer = stopped
    if (voice && voice.parts) voice.index=0
    transition('ready', message)
  }

  function cancelBridge(message) {
    if (stopTransfer) stopTransfer()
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
    lastData=0
    const cancel = startVoice(io,bytes,(status,fraction,rate,downloadedMs)=>{
      if (!alive || !timing || phase!=='voice') return
      lastReply=elapsed()
      if (status==='Sending') {
        timing.up=rate
        if (fraction===1) timing.uploadMs=lastReply
      }
      if (status==='Receiving') {
        if (timing.firstDataMs==null) timing.firstDataMs=lastReply
        if (rate!=null) timing.down=rate
        if (downloadedMs>(timing.downloadedMs || 0)) {
          lastData=lastReply
          timing.downloadedMs=downloadedMs
        }
      }
      stage=status
      progress=fraction
      draw()
    },(message,reply)=>{
      if (!alive || phase!=='voice') return
      stopTransfer=null
      if (reply && reply.code) code=reply.code.toUpperCase()
      if (!reply || !reply.bytes) return cancelBridge(message)
      timing.totalMs=elapsed()
      timing.readyAt=io.now()
      if (typeof reply.relayMs==='number' && reply.relayMs>=0) timing.relayMs=reply.relayMs
      voice=reply
      play()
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
    const file = voice ? (voice.path || VOICE_FILE) : verified ? RETURN_FILE : FILE
    if (io.size(file) !== (voice ? voice.bytes : bytes)) {
      timing = null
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
    if (voice && voice.turn!=null && timing && io.reportTiming) {
      const id=voice.turn
      voice.turn=null // Replays and older multi-file replies report only once.
      const {totalMs,uploadMs,firstDataMs,up,down,readyAt}=timing
      try {
        io.reportTiming({id,totalMs,uploadMs,firstDataMs,up,down,startMs:Math.max(0,io.now()-readyAt)})
      } catch (_) { /* measurements are optional */ }
    }
  }

  // Keep the completed file available if the player stops reporting progress.
  function stalled() {
    const player=handle
    if (!stopMedia()) return transition('stopping','Stop failed')
    replayPlayer=player
    starting=false
    if (voice.parts) voice.index=0
    transition('ready','Use Play reply')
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
      if (elapsed() - lastReply >= 15000 || (phase==='voice' ? elapsed()-lastData>=250000 : elapsed()>=90000)) {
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
    if (phase==='recording' && scan && ticks%2===0) {
      const result=scan(elapsed())
      if (result==='stop') return save()
      if (result.startsWith('Stop •')) scan=null
      auto=result
    }
    if (phase==='recording' && !localOnly && ticks===3 && io.preflight) {
      try { io.preflight() } catch (_) { /* normal link check still runs on send */ }
    }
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
      if (starting && voice) return stalled()
      if (reusing && stopMedia()) return play(true)
      return finishPlay('Load timed out')
    }
    if (phase === 'playing') {
      if (voice) {
        // Only require periodic events after this firmware has emitted one.
        if (lastProgress!=null && elapsed()-lastProgress>=2800) return stalled()
        if (ticks%5===0 && handle && handle.state && handle.state.STOPPED!=null) {
          let stopped=false
          try { stopped=handle.getStatus()===handle.state.STOPPED } catch (_) {}
          if (stopped) return stalled()
        }
      }
      const length=voice ? voice.ms : duration
      if (elapsed()>=length+3000) return finishPlay('Play timed out')
    }
    if (phase === 'playing' || phase === 'recording') draw()
  }

  return {
    open() { if (alive) clear() },
    phone, muse, volume,
    toggleAuto() {
      if (!alive || phase!=='recording') return
      if (scan) scan=null
      else { sample={}; scan=activityReader(io,elapsed(),sample,localOnly) }
      auto=scan ? 'Checking mic' : ''
      draw()
    },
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
