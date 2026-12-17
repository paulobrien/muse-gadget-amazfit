import { view } from './packet.js'

// Only completed, single-frame mono SILK/hybrid Opus recordings. Leave
// decoder warm-up and quiet speech at both ends. Silence inside a question
// is part of the utterance and is never removed.
export function questionRange(io,size,source) {
  const original={start:0,size}
  let chunk=source, base=0, at=0, time=0, active=0, first=-1, last=0
  let start=0, end=size, cutAt=0
  const recent=[]
  try {
    while (at<size) {
      if (size-at<10) return original
      if (!chunk || at-base+10>chunk.length) {
        const length=Math.min(4096,size-at)
        chunk=view(io.readChunk(at,length))
        if (!chunk || chunk.length!==length) return original
        base=at
      }
      const i=at-base, n=chunk[i+2]*256+chunk[i+3]
      const next=at+8+n, toc=chunk[i+8], config=toc>>3
      if (chunk[i] || chunk[i+1] || n<2 || n>1275 || next>size ||
          (toc&7)!==0 || config>=16) return original
      const flags=config<12 ? Math.max(1,config&3) : 1
      const ms=flags>1 || (config&1) ? 20 : 10
      const duration=ms*flags
      if (first<0) {
        recent.push({time,at})
        while (recent.length>1 && recent[1].time<=time-360) recent.shift()
      }
      for(let j=0;j<flags;j++) {
        if (!(chunk[i+9]&(128>>j))) continue
        if (first<0) {
          first=time
          if (recent[0].time>=300) {
            start=recent[0].at
          }
        }
        active+=ms
        last=time+duration
        cutAt=0
      }
      time+=duration
      if (last && !cutAt && time-last>=480) { end=next; cutAt=time }
      at=next
    }
  } catch (_) { return original }
  if (active<320 || time>31000) return original
  if (!cutAt || time-cutAt<300) end=size
  if (start===0 && end===size) return original
  return {start,size:end-start}
}
