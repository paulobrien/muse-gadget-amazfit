import { checksum, micProbe, startVoice, transferRate, VOICE_FILE } from './voice.js'
import { startBridge, RETURN_FILE } from './bridge.js'

// The recorder, decoder and file all belong to one foreground page.
export const FILE = 'mic-check.opus'
export const URI = 'data://' + FILE
export const LIMIT = 30000
const WAIT = 4000
export const PLAY_FILE = 'muse-play.opus'
export const NEXT_FILE = 'muse-next.opus'

// Only the relay knows which adjacent files share a continuous encoder.
// Never touch an original file, speculate about a growing file or wait
// for a future download. Bound temporary memory, including on Replay.
function playbackFile(io, parts, at, advancing, target) {
  const first=parts[at]
  const previous=advancing && parts[at-1]
  const trim=previous && previous.join && !previous.response ? (previous.longPause ? 5 : 2) : 0
  let end=at, bytes=first.bytes, ms=first.ms
  const limit=24576
  while (end+1<parts.length && parts[end].join && !parts[end].response &&
         bytes+parts[end+1].bytes<=limit) {
    end++
    bytes+=parts[end].bytes
    ms+=parts[end].ms
  }
  if ((!trim && end===at) || bytes>limit) return first
  try {
    let out, offset=0, skip=0
    for (let i=at;i<=end;i++) {
      const piece=parts[i]
      if (io.size(piece.path)!==piece.bytes) return first
      const raw=new Uint8Array(io.read(piece.path))
      if (raw.length!==piece.bytes || checksum(0,raw)!==piece.crc) return first
      if (i===at) {
        // A real player restart fills 40 or 100 ms of measured silence.
        // Leave at least 80 ms for the decoder before the next word.
        const v=new DataView(raw.buffer,raw.byteOffset,raw.length)
        for (let j=0;j<trim;j++) {
          const n=v.getUint32(skip)
          if (!n || n>1275 || skip+8+n>=raw.length) return first
          skip+=8+n
        }
        out=new Uint8Array(bytes-skip)
      }
      const data=i===at ? raw.subarray(skip) : raw
      out.set(data,offset)
      offset+=data.length
    }
    const crc=checksum(0,out)
    io.writePart(target,out.buffer)
    if (io.size(target)!==offset || checksum(0,new Uint8Array(io.read(target)))!==crc) return first
    return {path:target,bytes:offset,ms:ms-trim*20,count:end-at+1,trim:trim*20}
  } catch (_) { return first }
}

export function createSession(io, render) {
  let phase = 'idle', mic=null, micResult=''
  let link=io.checkLink ? 'new' : 'ready', linkMs, linkWaitMs
  // Home can display cached artwork immediately. Only an explicit Speak
  // tap may arm the mic, and a delayed response cannot arm it later.
  function probeLink() {
    if (!alive || link==='pending' || !io.checkLink) return
    const at=io.now()
    link='pending'
    function finish(step) {
      if (!alive || link!=='pending') return
      linkMs=Math.max(0,io.now()-at)
      link=step==='ready' ? 'ready' : ['settings','computer','active','compare','muse','other'].includes(step) ? 'setup' : 'offline'
      if (phase==='linking') {
        linkWaitMs=elapsed()
        if (link==='ready' && linkWaitMs<2000) return record()
        transition('idle',link==='offline' ? 'Open Zepp and retry' : link==='ready' ? 'Tap Speak again' : '')
      }
      if (phase==='idle' && link==='setup') io.showSetup()
    }
    try { io.checkLink().then(r=>finish(r && r.step),()=>finish()) }
    catch (_) { finish() }
  }
  let alive = true
  let handle = null
  let recorder = null, startEvent = false
  let replayPlayer = null, reusing = false
  let starting=false, lastProgress=null
  let canPoll = false
  let playingFile=null, staged=null, plain=false, joined=0, completedAt=null
  // Only the first live pass is measured. The original timing receipt
  // can precede several handoffs, so send one more bounded sample once
  // the final file starts. Never put a file name or voice data in it.
  let trace=null, waitingAt=null, waitMs=0, previousMs=0
  function reportPlayback(partial=false,finished=false) {
    if (!trace || trace.id==null || !io.reportTiming || !voice || !voice.parts) return
    const files=voice.parts.length
    if (!partial && !finished && (phase!=='playing' || !playingFile ||
        voice.index+(playingFile.count || 1)<files)) return
    const {id,...sample}=trace
    trace=null
    if (files<2) return
    try { io.reportTiming({id,playback:{...sample,files,joined,partial:partial?1:0}}) }
    catch (_) { /* optional, including during page teardown */ }
  }
  function resetPlayback(replay=false) {
    trace=null
    waitingAt=null
    waitMs=previousMs=0
    playingFile=staged=null
    plain=false
    joined=0
    completedAt=null
    if (timing && io.activeVoice && voice) {
      timing.replay=replay
      timing.player=''
    }
  }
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
  let chat=false, chatId=null, countdown=false, inFlight=false, waitingTail=false, transferStart=0, transferTicks=0
  const transferTime=()=>Math.max(transferTicks*100,io.now()-transferStart)

  const elapsed = () => Math.max(ticks * 100, io.now() - started)
  function draw() {
    if (!alive) return
    const length = voice ? voice.ms : duration
    const time = phase === 'recording' ? Math.min(elapsed(), LIMIT)
      : phase === 'playing' ? Math.min(elapsed(), length) : length
    render({ phase, chat, micResult, secondsLeft:countdown ? Math.max(0,12-Math.floor(elapsed()/1000)) : 0, time, timing, yourTurn:!!(voice && voice.prompted), elapsedMs: timing && timing.totalMs == null ? (inFlight ? transferTime() : elapsed()) : 0, duration:length, bytes, error, verified, progress, stage, code, voice:!!voice })
  }

  function transition(next, message) {
    if (timer !== null) io.cancel(timer)
    timer = null
    phase = next
    error = message || ''
    started = io.now()
    ticks = 0
    const busy = ['linking', 'arming', 'recording', 'saving', 'loading', 'playing', 'bridge', 'voice'].includes(next)
    if (busy || countdown) timer = io.every(tick, 100)
    io.awake(busy || countdown)
    draw()
    if (next==='recording' && io.preflight) {
      try { io.preflight() } catch (_) { /* normal link check still runs on send */ }
    }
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

  function chatAction(action) {
    if (chatId==null) return
    const id=chatId
    if (action==='done') chatId=null
    try {
      io.request({op:'conversation',id,action},{timeout:4000}).then(status=>{
        if (alive && countdown && chatId===id && action==='ready' && status && status.ok===false) {
          endChat()
          transition('ready','Chat ended')
        }
      }).catch(()=>{})
    } catch (_) {}
  }
  function endChat() {
    countdown=false
    chatAction('done')
  }

  function clear(message) {
    endChat()
    // Drop failed or unconfirmed starts so their callbacks cannot affect a later take.
    const discardRecorder = phase === 'arming' || (phase === 'recording' && !!message)
    if (!stopMedia()) return transition('stopping', 'Stop failed')
    verified = false
    progress = -1
    if (discardRecorder) recorder = null
    voice = timing = null
    stage = code = ''
    duration = bytes = 0
    if (!io.erase()) return transition('blocked', 'Cleanup failed')
    transition('idle', message)
  }

  function record() {
    if (countdown) {
      if (elapsed()>=12000) {
        endChat()
        return transition('ready','Chat ended')
      }
      countdown=false
      chatAction('speak')
    }
    // Never re-submit the previous question. Starting a new take discards
    // the previous reply and its timing, including on a failed mic start.
    voice=timing=null
    micResult=''
    mic=io.readChunk ? micProbe(io) : null
    verified=false
    progress=-1
    duration=bytes=0
    if (!io.erase()) { endChat(); return transition('blocked', 'Cleanup failed') }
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
      if (mic) micResult=mic.result(duration)
      mic=null
      handle = null
      if (!io.request) transition('ready')
      else sendClip()
    } else {
      previousSize = size
    }
  }

  function advanceReply() {
    if (playingFile && playingFile.count>1 && voice && voice.parts)
      voice.index+=playingFile.count-1
    playingFile=null
    if (inFlight) {
      const previous=voice && voice.parts && voice.parts[voice.index]
      if (previous && ++voice.index<voice.parts.length) return play()
      waitingAt=io.now()
      waitingTail=true
      stage=previous && previous.response ? 'Muse working' : 'Buffering'
      return transition('voice')
    }
    if (voice && voice.parts) {
      if (++voice.index<voice.parts.length) return play()
      voice.index=0
    }
    replyComplete()
  }

  function replyComplete() {
    if (io.activeVoice && timing && voice && !timing.player) timing.player='One file'
    reportPlayback(false,true)
    if (chatId!=null) {
      countdown=true
      chatAction('ready')
    }
    const cue=voice && voice.followUp && !voice.prompted
    if (cue) voice.prompted=true
    transition('ready')
    if (cue && io.prompt) {
      try { io.prompt() } catch (_) { /* haptics are optional */ }
    }
  }

  function finishPlay(message) {
    reportPlayback(true)
    endChat()
    if (inFlight) return cancelBridge(message || 'Cancelled')
    const stopped = phase === 'playing' && !message ? handle : null
    if (!stopMedia()) return transition('stopping', 'Stop failed')
    replayPlayer = stopped
    if (voice && voice.parts) voice.index=0
    transition('ready', message)
  }

  function cancelBridge(message) {
    endChat()
    if (inFlight) {
      inFlight=waitingTail=false
      if (handle) {
        const player=handle
        if (!stopMedia()) {
          if (stopTransfer) stopTransfer()
          return transition('stopping','Stop failed')
        }
        replayPlayer=player
      }
      voice=null
    }
    if (stopTransfer) stopTransfer()
    stopTransfer = null
    progress = -1
    timing = null
    transition(bytes ? 'ready' : 'idle', message)
  }

  function muse() {
    if (!alive || (phase !== 'idle' && phase !== 'ready') || voice) return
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
    resetPlayback()
    if (bytes && io.activeVoice) {
      trace={edges:[],switches:0,maxSwitchMs:0,maxWaitMs:0,maxGapMs:0,totalWaitMs:0,totalSwitchMs:0}
      if (linkMs!=null) {
        timing.linkMs=linkMs
        timing.linkWaitMs=linkWaitMs || 0
        linkMs=linkWaitMs=undefined
      }
    }
    inFlight=true
    waitingTail=false
    transferTicks=0
    transferStart=io.now()
    transition('voice')
    lastData=0
    const cancel = startVoice(io,bytes,(status,fraction,rate,downloadedMs)=>{
      if (!alive || !timing || !inFlight) return
      lastReply=transferTime()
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
      if (!waitingTail) stage=status
      progress=fraction
      draw()
    },(message,reply)=>{
      if (!alive || !inFlight) return
      stopTransfer=null
      if (reply && reply.code) code=reply.code.toUpperCase()
      if (!reply || !reply.bytes) return cancelBridge(message)
      inFlight=false
      chatId=chat ? reply.turn : null
      if (trace) trace.id=reply.turn
      timing.totalMs=transferTime()
      timing.readyAt=io.now()
      if (typeof reply.relayMs==='number' && reply.relayMs>=0) timing.relayMs=reply.relayMs
      if (voice) {
        // Keep the active player cursor. Completion can arrive before,
        // during or after playback of any number of intermediate files.
        const current=voice
        voice={...reply,index:current.index,path:current.path,bytes:current.bytes,ms:current.ms}
        if (timing.audibleMs!=null) reportStart()
        if (!waitingTail) { reportPlayback(); return stageNext() }
        waitingTail=false
        if (voice.index>=voice.parts.length) {
          voice.index=0
          return replyComplete()
        }
      } else voice=reply
      play()
    }, piece=>{
      if (!alive || !inFlight) return
      if (voice) {
        voice.parts.push(piece)
        if (!waitingTail) return stageNext()
        waitingTail=false
      } else voice={parts:[piece],index:0}
      play()
    }, chat && bytes ? {chat:true,previous:chatId} : null)
    if (inFlight) stopTransfer=cancel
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

  // Do file work while the current clip owns the only player. Rotate
  // scratch paths so a file that Zepp has opened is never extended.
  function stageNext() {
    if (!io.activeVoice || plain || phase!=='playing' || !playingFile || !voice || !voice.parts) return
    const at=voice.index+(playingFile.count || 1)
    const parts=voice.parts
    if (at>=parts.length || voice.ms-elapsed()<300) return
    if (staged && (staged.at===at && staged.length===parts.length)) return
    const target=playingFile.path===PLAY_FILE ? NEXT_FILE : PLAY_FILE
    staged=null
    const piece=playbackFile(io,parts,at,true,target)
    if (piece.count) staged={piece,at,length:parts.length}
  }

  function play(fresh = false) {
    if (waitingAt!=null) {
      waitMs=Math.max(0,io.now()-waitingAt)
      waitingAt=null
    }
    if (voice && voice.parts) {
      const ready=staged
      staged=null
      let piece=voice.parts[voice.index]
      if (io.activeVoice && !plain) {
        if (ready && ready.at===voice.index && io.size(ready.piece.path)===ready.piece.bytes)
          piece=ready.piece
        else piece=playbackFile(io,voice.parts,voice.index,completedAt!=null,PLAY_FILE)
      }
      playingFile=piece
      voice.bytes=piece.bytes
      voice.ms=piece.ms
      voice.path=piece.path
    }
    const file = voice ? (voice.path || VOICE_FILE) : verified ? RETURN_FILE : FILE
    if (io.size(file) !== (voice ? voice.bytes : bytes)) {
      timing = null
      if (inFlight) return cancelBridge('Reply missing')
      if (voice) { endChat(); voice = null; return transition('ready','Reply missing') }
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
      if (player.setSource(player.source.FILE, { file: 'data://' + file })===false)
        throw Error('Cannot open')
      if (player.prepare() === false) throw Error('Cannot prepare')
    } catch (_) {
      if (retryOriginal()) return
      if (cached && stopMedia()) return play(true)
      finishPlay('Player unavailable')
    }
  }

  function retryOriginal() {
    if (!playingFile || !playingFile.count || phase!=='loading') return false
    plain=true
    const old=handle
    if (!stopMedia()) { transition('stopping','Stop failed'); return true }
    replayPlayer=old
    play()
    return true
  }

  function confirmStart() {
    if (!starting || phase!=='loading') return
    starting=false
    if (io.activeVoice && voice && timing && playingFile) {
      joined+=(playingFile.count || 1)-1
      const label=joined ? 'Joined '+joined+' ·' : 'Gap'
      if (completedAt!=null) {
        const gap=Math.max(0,Math.round(io.now()-completedAt))
        timing.player=label+' '+gap+' ms'
        if (trace) {
          const wait=Math.min(gap,Math.round(waitMs)), local=gap-wait
          const response=voice.parts[voice.index-1].response ? 1 : 0
          trace.switches++
          trace.maxGapMs=Math.max(trace.maxGapMs,gap)
          trace.maxWaitMs=Math.max(trace.maxWaitMs,wait)
          trace.maxSwitchMs=Math.max(trace.maxSwitchMs,local)
          trace.totalWaitMs+=wait
          trace.totalSwitchMs+=local
          if (trace.edges.length<6) trace.edges.push([previousMs,voice.ms,wait,local,response])
        }
      }
      else if (joined) timing.player='Joined '+joined
    }
    if (trace && voice) {
      if (completedAt==null) trace.reserveMs=Math.max(0,Math.round((timing.downloadedMs || 0)-voice.ms))
      previousMs=voice.ms
      waitMs=0
    }
    completedAt=null
    transition('playing')
    if (voice && inFlight && timing && timing.audibleMs==null) timing.audibleMs=transferTime()
    reportStart()
    reportPlayback()
    stageNext()
  }

  function reportStart() {
    if (voice && voice.turn!=null && timing && io.reportTiming) {
      const id=voice.turn
      voice.turn=null // Replays and older multi-file replies report only once.
      const {totalMs,uploadMs,firstDataMs,up,down,readyAt}=timing
      try {
        io.reportTiming({id,totalMs,uploadMs,firstDataMs,up,down,
          ...(voice.rx ? {rx:{...voice.rx,linkMs:timing.linkMs,linkWaitMs:timing.linkWaitMs}} : {}),
          ...(timing.audibleMs!=null ? {audibleMs:timing.audibleMs,startMs:0}
            : {startMs:Math.max(0,io.now()-readyAt)})})
      } catch (_) { /* measurements are optional */ }
    }
  }

  // Keep the completed file available if the player stops reporting progress.
  function stalled() {
    reportPlayback(true)
    endChat()
    if (inFlight) return cancelBridge('Playback stalled')
    const player=handle
    if (!stopMedia()) return transition('stopping','Stop failed')
    replayPlayer=player
    starting=false
    if (voice.parts) voice.index=0
    transition('ready','Use Replay')
  }

  function bind(player) {
    const current = () => alive && handle === player
    player.addEventListener(player.event.PREPARE, ok => {
      if (!current() || phase !== 'loading' || starting) return
      if (!ok) {
        if (retryOriginal()) return
        if (reusing && stopMedia()) return play(true)
        return finishPlay('Cannot decode')
      }
      try {
        // PREPARE only confirms that a file opened. Wait for actual playback.
        starting=true
        if (player.start() === false && starting) throw Error('Start rejected')
      } catch (_) { if (!retryOriginal()) finishPlay('Play failed') }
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
      completedAt=io.now()
      if (!stopMedia()) return transition('stopping','Stop failed')
      replayPlayer = player
      advanceReply()
    })
    player.addEventListener(player.event.PLAY, ok => {
      if (current() && ok===true) return confirmStart()
      if (current() && ok === false) {
        if (retryOriginal()) return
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
        reportPlayback(true)
        if (inFlight) return cancelBridge('Playback stopped')
        endChat()
        if (voice && voice.parts) { voice.index=0; return transition('ready','Use Replay') }
        advanceReply()
      }
    })
  }

  function tick() {
    if (!alive) return
    // Keep a fallback cutoff if the phone syncs the clock backwards.
    ticks++
    if (phase==='ready' && countdown) {
      if (elapsed()>=12000) {
        endChat()
        return transition('ready','Chat ended')
      }
      if (ticks%5===0) draw()
      return
    }
    if (inFlight) {
      transferTicks++
      if (transferTime()-lastReply>=15000 || transferTime()-lastData>=250000)
        return cancelBridge('Link timed out')
    }
    if ((phase==='recording' || phase==='playing') && ticks%100===0) io.awake(true)
    if (phase === 'voice' || phase === 'bridge') {
      if (phase==='bridge' && (elapsed()-lastReply>=15000 || elapsed()>=90000)) {
        return cancelBridge(progress < 0 ? 'Open Zepp' : 'Link timed out')
      }
      if (ticks % 100 === 0) io.awake(true)
      if (timing && ticks % 2 === 0) draw()
      return
    }
    if (phase==='linking') {
      if (elapsed()>=2000) transition('idle','Tap Speak again')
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
    if (phase==='recording' && mic && ticks%5===0) mic.sample(elapsed())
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
      if (starting && voice) return stalled()
      if (retryOriginal()) return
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
    open() {
      if (!alive) return
      try { chat=!!io.readChat && io.readChat()===true }
      catch (_) { chat=false }
      clear()
      if (link==='new') probeLink()
    },
    phone, volume,
    muse() {
      if (alive && io.checkLink && phase==='idle' && link!=='ready') {
        link='setup'
        return io.showSetup()
      }
      muse()
    },
    toggleChat() {
      if (!alive || phase!=='idle') return
      chat=!chat
      const warning='Setting not saved'
      let saved=true
      try { if (io.saveChat) saved=io.saveChat(chat)!==false }
      catch (_) { saved=false }
      if (!saved) error=warning
      else if (error===warning) error=''
      draw()
    },
    speakAgain() {
      if (alive && phase==='ready' && timing && timing.totalMs!=null && !inFlight) record()
    },
    main() {
      if (!alive) return
      switch (phase) {
        case 'idle':
          if (link==='ready') return record()
          if (link==='setup') return io.showSetup()
          transition('linking')
          if (link!=='pending') probeLink()
          return
        case 'linking': return transition('idle')
        case 'arming': return clear()
        case 'recording': return save()
        case 'ready': endChat(); resetPlayback(true); return play()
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
      reportPlayback(true)
      endChat()
      alive = false
      recorder = replayPlayer = null
      if (timer !== null) io.cancel(timer)
      stopMedia()
      if (stopTransfer) stopTransfer()
      stopTransfer = null
      io.awake(false)
      io.erase()
    }
  }
}
