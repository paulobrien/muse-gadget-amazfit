// Optional, per-take voice activity detection. Zepp exposes a file, not
// samples. Only inspect complete single-frame mono SILK or hybrid Opus
// packets. RFC 6716 sections 3.1 and 4.2.3 put the first equiprobable
// activity flag in the high bit of the first byte after the TOC.
// Never infer silence from file size, a read failure or missing packets.
const PAUSE=1600
const MIN_SPEECH=320
const BLOCK=4096

export function activityReader(io, enabledAt) {
  let at=0, audio=0, speech=0, quiet=0, seen=false
  let lastData=enabledAt, unavailable=false
  function fallback() {
    unavailable=true
    return 'Use manual stop'
  }
  return function scan(now) {
    if (unavailable) return 'Use manual stop'
    try {
      const size=io.size()
      if (size<at || now-lastData>2400) return fallback()
      const available=size-at, count=Math.min(BLOCK,available)
      if (count>=9) {
        const chunk=new Uint8Array(io.readChunk(at,count))
        if (chunk.length!==count) return fallback()
        let i=0
        while (i+8<=count) {
          const n=chunk[i+2]*256+chunk[i+3]
          if (chunk[i] || chunk[i+1] || n<2 || n>1275) return fallback()
          if (i+8+n>count) break
          const toc=chunk[i+8], config=toc>>3
          if ((toc&7)!==0 || config>=16 || (config<12 && (config&3)>1)) return fallback()
          const ms=(config&1) ? 20 : 10
          audio+=ms
          if (chunk[i+9]&128) {
            speech+=ms
            if (speech>=MIN_SPEECH) seen=true
            quiet=0
          } else {
            quiet+=ms
            if (quiet>=200) speech=0
          }
          i+=8+n
        }
        if (i) { at+=i; lastData=now }
        // Refuse to act on old packets when the writer buffers its output.
        if (audio>now+350) return fallback()
        if (i && count===available && Math.abs(now-audio)<=250) {
          if (seen && quiet>=PAUSE && now-enabledAt>=PAUSE) return 'stop'
          return seen ? (quiet>=700 ? 'Auto • pausing' : 'Auto listening') : 'Auto • speak now'
        }
      }
      return 'Checking mic'
    } catch (_) { return fallback() }
  }
}
