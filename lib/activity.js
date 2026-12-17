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
    return {audio,active,match,live:live.audio || 0,liveActive:live.active || 0,toc:data[8]}
  } catch (_) { return null }
}

export function activityReader(io, enabledAt, stats={}) {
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
      // Read from byte zero on small files. This also bypasses stale directory
      // lengths and firmware that disregards nonzero positions on open files.
      // Beyond 64 KiB bound allocations by reading a short overlap instead.
      const probe=!!io.peekRecording
      const available=probe ? 0 : io.size()-at
      if (!probe && available<0) return 'Stop • file reset'
      if (!probe && available<9) return waiting(at ? 'stalled' : 'empty')
      const request=probe ? BLOCK : Math.min(BLOCK,available)
      let chunk
      if (probe) {
        const start=at+BLOCK<=65536 ? 0 : at-tail.length
        const buffer=io.peekRecording(start,at-start+BLOCK)
        const data=buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
        if (data.length<at-start) return waiting('stalled')
        if (tail) {
          for(let j=0;j<tail.length;j++) {
            if(data[at-start-tail.length+j]!==tail[j]) return 'Stop • file changed'
          }
        }
        chunk=data.subarray(at-start)
      } else chunk=new Uint8Array(io.readChunk(at,request))
      const count=chunk.length
      if (count>0 && at+count>lastVisible) {
        lastVisible=at+count
        if (stats.first==null) stats.first=now
        stats.updates++
      }
      if (count>request || (!probe && count!==request)) return waiting('read failed')
      if (count<9) return waiting(at ? 'stalled' : 'empty')
      const i=packets(chunk,activity)
      if (i<0) return i===-1 ? 'Stop • packet size' : 'Stop • Opus mode'
      if (!i) return waiting('incomplete')
      sum=checksum(chunk,i,sum)
      tail=chunk.slice(Math.max(0,i-24),i)
      at+=i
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
      const backlog=probe ? count===BLOCK : count!==available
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
