// Zepp exposes an Opus file, not samples. Inspect only complete packets.
// For a single mono SILK or hybrid frame the first equiprobable bits
// after the TOC are activity flags (RFC 6716 sections 3.1 and 4.2.3).
// A blocked file or missing packet is never evidence of silence.
const PAUSE=1600, MIN_SPEECH=320, BLOCK=4096

export function activityReader(io, enabledAt, stats={}) {
  let at=0, audio=0, speech=0, quiet=0, seen=false
  let lastData=enabledAt, status='Checking mic', retryAt=0
  let lastVisible=0
  stats.updates=0
  function activity(active,ms) {
    audio+=ms
    if (active) {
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
      const size=io.size()
      // Some writers update the directory entry only on close. Try a
      // bounded positioned read if stat shows no more complete records.
      const available=size-at
      const probe=available<9 && !!io.peekRecording
      if (available<0 && !probe) return 'Stop • file reset'
      if (!probe && available<9) return waiting(at ? 'stalled' : 'empty')
      const request=probe ? BLOCK : Math.min(BLOCK,available)
      const chunk=new Uint8Array(probe ? io.peekRecording(at,request) : io.readChunk(at,request))
      const count=chunk.length
      if (count>0 && at+count>lastVisible) {
        lastVisible=at+count
        if (stats.first==null) stats.first=now
        stats.updates++
      }
      if (count>request || (!probe && count!==request)) return waiting('read failed')
      if (count<9) return waiting(at ? 'stalled' : 'empty')
      let i=0
      while (i+8<=count) {
        const n=chunk[i+2]*256+chunk[i+3]
        if (chunk[i] || chunk[i+1] || n<2 || n>1275) return 'Stop • packet size'
        if (i+8+n>count) break
        const toc=chunk[i+8], config=toc>>3
        if ((toc&7)!==0 || config>=16) return 'Stop • Opus mode'
        // 40 and 60 ms SILK packets carry two or three 20 ms flags.
        const flags=config<12 ? Math.max(1,config&3) : 1
        const duration=flags>1 || (config&1) ? 20 : 10
        for (let j=0;j<flags;j++) activity(chunk[i+9]&(128>>j),duration)
        i+=8+n
      }
      if (!i) return waiting('incomplete')
      at+=i
      lastData=now
      stats.issue=null
      if (audio>now+350) return 'Stop • timing'
      // Never decide from old data while catching up or mid-packet.
      const backlog=probe ? count===BLOCK : count!==available
      if (backlog || Math.abs(now-audio)>250) {
        status='Auto • catching up'
        return status
      }
      if (i===count && seen && quiet>=PAUSE && now-enabledAt>=PAUSE) return 'stop'
      status=seen ? (quiet>=700 ? 'Auto • pausing' : 'Auto listening') : 'Auto • speak now'
      return status
    } catch (e) {
      return waiting(e && e.message==='Live read failed' ? 'read error' : 'locked')
    }
  }
}
