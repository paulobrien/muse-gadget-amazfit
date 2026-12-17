// Zepp exposes an Opus file, not samples. Inspect only complete packets.
// For a single mono SILK or hybrid frame the first equiprobable bits
// after the TOC are activity flags (RFC 6716 sections 3.1 and 4.2.3).
// A blocked file or missing packet is never evidence of silence.
const PAUSE=1600, MIN_SPEECH=320, BLOCK=4096

function packets(chunk,activity) {
  const count=chunk.length
  let i=0
  while (i+8<=count) {
    const n=chunk[i+2]*256+chunk[i+3]
    if (chunk[i] || chunk[i+1] || n<2 || n>1275) return -1
    if (i+8+n>count) break
    const toc=chunk[i+8], config=toc>>3
    if ((toc&7)!==0 || config>=16) return -2
    // 40 and 60 ms SILK packets carry two or three 20 ms flags.
    const flags=config<12 ? Math.max(1,config&3) : 1
    const duration=flags>1 || (config&1) ? 20 : 10
    for (let j=0;j<flags;j++) activity(chunk[i+9]&(128>>j),duration)
    i+=8+n
  }
  return i
}

function checksum(data,n,sum=0) {
  for(let i=0;i<n;i++) sum=((sum<<5)-sum+data[i])>>>0
  return sum
}

// Only Test mic inspects a finished file. Compare the exact range the live
// reader saw, independent of the final packets flushed by recorder.stop().
export function inspectRecording(io,size,live) {
  if (!io.read || !size || size>96*1024) return null
  try {
    const data=new Uint8Array(io.read())
    if (data.length!==size) return null
    let audio=0, active=0
    const count=packets(data,(flag,ms)=>{audio+=ms; if(flag) active+=ms})
    if (count!==size) return null
    const match=live.bytes ? live.bytes<=size && checksum(data,live.bytes)===live.sum : null
    let probes
    if (live.probes) {
      const coverage=n=>n==null ? '-' : Math.min(100,Math.round(100*n/size))+'%'
      const {seq,file,cursor}=live.probes
      const exact=!cursor ? '-' : cursor.end<=size && checksum(data,cursor.end)===cursor.sum
        ? coverage(cursor.end) : 'diff'
      probes={seq:coverage(seq),file:coverage(file),exact}
    }
    return {...(probes ? {probes} : {}),audio,active,match,live:live.audio || 0,liveActive:live.active || 0,toc:data[8],
      mode:live.mode || 'None',visible:Math.min(100,Math.round((live.visible || 0)*100/size))}
  } catch (_) { return null }
}

// Reopen for each poll. Ask only for the next window and a small part of
// the preceding packet so a seek that returned the wrong bytes is detectable.
function liveWindow(io,at,tail,sum,lag,stats,now) {
  const size=io.size ? io.size() : 0
  stats.visible=Math.max(stats.visible || 0,size)
  const overlap=tail ? tail.length : 0
  const start=at-overlap
  const growing=size>at && size>(stats.lastSize || 0)
  stats.lastSize=size
  const length=growing ? Math.min(BLOCK,size-start) : BLOCK
  let error=null, changed=false
  function read(from,n,mode) {
    let data
    try {
      const raw=io.peekRecording(from,n)
      data=raw instanceof Uint8Array ? raw : new Uint8Array(raw)
    } catch(e) { error=e; return null }
    if (data.length>n) { error=Error('Live read failed'); return null }
    const skip=at-from
    if (data.length<skip) return null
    for(let j=0;j<overlap;j++) {
      if(data[skip-overlap+j]!==tail[j]) { changed=true; return null }
    }
    if (mode==='Prefix' && checksum(data,at)!==sum) { changed=true; return null }
    return {chunk:data.subarray(skip),mode,backlog:data.length===BLOCK || from+data.length<size}
  }
  let part=read(start,length,'Range')
  const complete=p=>p && p.chunk.length>=8 && p.chunk.length>=8+p.chunk[2]*256+p.chunk[3]
  if (complete(part)) { stats.recovering=false; return part }
  // Some readers ignore the position. Retry from zero only while the
  // entire prefix still fits in one window. Never grow a read past 4 KiB.
  if (start>0 && at<BLOCK-9 && (changed || lag>=600)) {
    const prefix=read(0,BLOCK,'Prefix')
    if (complete(prefix)) return prefix
    // A full prefix may end partway through a packet. Move on to the
    // independent snapshot instead of retrying that same fragment forever.
    if (prefix && !prefix.backlog && changed) {
      // The verified prefix may itself be stale. Still try the other APIs.
      changed=false
      part=prefix
    }
  }
  // A stale directory length must not suppress every independent read.
  // Never use the old unchecked exact-offset path to decide when to stop.
  const probes=stats.probes
  const stalled=changed || lag>=600 || error || stats.recovering
  if (stalled && probes && at && !changed) {
    try {
      const prev=probes.cursor || {end:at,sum}
      const raw=io.peekRecording(prev.end,BLOCK)
      const chunk=new Uint8Array(raw)
      if (chunk.length<=BLOCK && prev.end+chunk.length<=96*1024) {
        probes.cursor={end:prev.end+chunk.length,sum:checksum(chunk,chunk.length,prev.sum)}
      }
    } catch (_) { /* Test mic only. Compare this prefix after close. */ }
  }
  let best=null
  function consider(raw,mode) {
    const file=raw instanceof Uint8Array ? raw : new Uint8Array(raw)
    if (file.length>65536 || file.length<at) return
    if (checksum(file,at)!==sum) { changed=true; return }
    if (file.length<=at || (file.length<size && !(mode==='Seq' && file.length===at+BLOCK))) return
    const candidate={chunk:file.subarray(at,at+BLOCK),mode,
      backlog:file.length>=at+BLOCK || file.length===65536}
    if (complete(candidate) && (!best || candidate.chunk.length>best.chunk.length)) best=candidate
  }
  if (stalled && at<65536 && size<=65536) {
    if (io.sequentialRecording) {
      try {
        const data=io.sequentialRecording(Math.min(at+BLOCK,65536))
        if (probes) probes.seq=Math.max(probes.seq || 0,data.byteLength)
        consider(data,'Seq')
      } catch (_) { /* The writer may lock sequential reads. */ }
    }
    // Bound whole-file probes on stale metadata to the first ten seconds.
    // Longer recordings continue to use the capped sequential path.
    if (io.read && (size>at || (io.sequentialRecording && now<=10000)) && (!best || probes)) {
      try {
        const data=io.read()
        if (probes) probes.file=Math.max(probes.file || 0,data ? data.byteLength : 0)
        consider(data,'File')
      } catch (_) { /* Manual Stop always remains available. */ }
    }
    if (best) { stats.recovering=true; return best }
  }
  if (changed) return {changed:true}
  if (!part && error) throw error
  return part
}

export function activityReader(io, enabledAt, stats={}, localTest=false) {
  // In Test mic only, allow the recorder to accumulate audio before the
  // first stat/open. No other timing or speech gates are relaxed.
  const compare=localTest && !!io.sequentialRecording
  if (compare) stats.probes={}
  let at=0, audio=0, speech=0, quiet=0, seen=false
  let lastData=enabledAt, status='Checking mic', retryAt=0
  let lastVisible=0, tail=null, sum=0, positive=0
  let bestLag=Infinity, stableSince=0, stableReads=0
  let partialQuiet=false
  stats.updates=0
  function activity(active,ms) {
    audio+=ms
    if (active) {
      positive+=ms
      speech+=ms
      if (speech>=MIN_SPEECH) seen=true
      quiet=0
    } else {
      quiet+=ms
      if (quiet>=200) speech=0
    }
  }
  return function scan(now) {
    if (compare && now<2400) return 'Mic test • speak now'
    if (now<retryAt) return status
    const lag=now-lastData
    // Some firmware buffers several packets or locks the file briefly.
    // Retry without moving the cursor. After a long stall, probe only
    // once a second. A slow first flush does not disable detection.
    const waiting=reason=>{
      stats.issue=reason
      if (lag>=2400) {
        retryAt=now+1000
        status='Waiting • '+reason
      }
      return status
    }
    try {
      let chunk, backlog, mode
      if (io.peekRecording) {
        const result=liveWindow(io,at,tail,sum,lag,stats,now)
        if (!result) return waiting(at ? 'stalled' : 'empty')
        if (result.changed) return 'Stop • file changed'
        chunk=result.chunk
        backlog=result.backlog
        mode=result.mode
      } else {
        const available=io.size()-at
        if (available<0) return 'Stop • file reset'
        if (available<9) return waiting(at ? 'stalled' : 'empty')
        const request=Math.min(available,BLOCK)
        chunk=new Uint8Array(io.readChunk(at,request))
        if (chunk.length!==request) return waiting('read failed')
        backlog=available>request
        mode='Range'
      }
      const count=chunk.length
      if (count>0 && at+count>lastVisible) {
        lastVisible=at+count
        if (stats.first==null) stats.first=now
        stats.updates++
      }
      if (count<9) return waiting(at ? 'stalled' : 'empty')
      const i=packets(chunk,activity)
      if (i<0) return i===-1 ? 'Stop • packet size' : 'Stop • Opus mode'
      if (!i) return waiting('incomplete')
      sum=checksum(chunk,i,sum)
      tail=chunk.slice(Math.max(0,i-24),i)
      at+=i
      stats.lastData=now
      stats.mode=mode
      stats.audio=audio
      stats.active=positive
      stats.sum=sum
      stats.bytes=at
      lastData=now
      stats.issue=null
      const delay=now-audio
      stats.delay=delay
      stats.seen=seen
      if (seen) stats.longest=Math.max(stats.longest || 0,quiet)
      if (delay < -350) return 'Stop • timing'

      // The device can report START before the recorder begins publishing
      // frames. Learn the smallest delay observed at the live edge. Never
      // move that baseline up to accommodate a stalled or slower writer.
      if (!backlog) bestLag=Math.min(bestLag,Math.max(0,delay))
      const steady=!backlog && delay>=-250 && delay<=1200 && delay-bestLag<=200
      if (!steady || lag>800) {
        stableReads=0
        partialQuiet=false
      }
      if (steady && lag<=800) {
        if (!stableReads) stableSince=now
        stableReads++
      }
      const calibrated=stableReads>=4 && now-stableSince>=600
      if (backlog || (Math.abs(delay)>250 && !calibrated)) {
        status=delay>1200 ? 'Audio delayed' : 'Auto • catching up'
        return status
      }
      // Files written in fixed-size blocks can always end mid-packet.
      // Never classify a fragment. When a quiet read ends mid-packet,
      // wait for the next read to complete it and confirm more quiet.
      const confirmed=i===count || (partialQuiet && quiet>=PAUSE+200)
      partialQuiet=i<count && quiet>=PAUSE
      if (confirmed && seen && quiet>=PAUSE && now-enabledAt>=PAUSE) {
        stats.stopped=true
        return 'stop'
      }
      status=seen ? (quiet>=700 ? 'Auto • pausing' : 'Auto listening') : 'Auto • speak now'
      return status
    } catch (e) {
      return waiting(e && e.message==='Live read failed' ? 'read error' : 'locked')
    }
  }
}
