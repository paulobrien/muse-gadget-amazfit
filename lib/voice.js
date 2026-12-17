import { MAX_QUESTION, view } from './packet.js'
export const partFile = n=>'muse-voice-'+n+'.opus'
export const VOICE_FILE = 'muse-reply.opus'
const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
export function encode(bytes) {
  let result = ''
  for (let i=0;i<bytes.length;i+=3) {
    const bits = (bytes[i]<<16) | (bytes[i+1]<<8) | (bytes[i+2] || 0)
    result += abc[bits>>18] + abc[(bits>>12)&63] +
      (i+1<bytes.length ? abc[(bits>>6)&63] : '=') + (i+2<bytes.length ? abc[bits&63] : '=')
  }
  return result
}

export function decode(chunk, bytes, at) {
  for (let i=0;i<chunk.length;i+=4) {
    const v = (abc.indexOf(chunk[i])<<18) | (abc.indexOf(chunk[i+1])<<12) |
      (Math.max(0,abc.indexOf(chunk[i+2]))<<6) | Math.max(0,abc.indexOf(chunk[i+3]))
    bytes[at++] = v>>16
    if (chunk[i+2] !== '=') bytes[at++] = v>>8
    if (chunk[i+3] !== '=') bytes[at++] = v
  }
  return at
}

// Decimal kB/s of audio payload. Only subtract durations measured entirely
// on the phone, since the two devices may have different wall clocks.
export function transferRate(bytes, elapsed, waitMs = 0) {
  const ms = elapsed - Math.max(0,waitMs)
  return ms > 0 && bytes > 0 ? bytes / ms : 0
}

let serial = 0
export function startVoice(io,size,report,finish,onPart,releaseFile) {
  const id = (io.now()+ ++serial) >>> 0
  let active = true, source, bytes, timer, filled = 0
  let sendingAt, receivingAt, part=0, receivedBytes=0, receiveTime=0
  const streaming=!!(onPart && io.writePart)
  const growing=streaming && typeof io.appendVoice==='function'
  let joined, receivedMs=0
  let leadTimer, first
  function clearLead() {
    if (leadTimer!=null) io.cancel(leadTimer)
    leadTimer=null
    first=null
  }
  function startPlayback() {
    if (!active || !first) return
    const clip=first
    clearLead()
    onPart(clip)
  }
  function stop() {
    if (!active) return
    active = false
    clearLead()
    if (timer != null) io.cancel(timer)
    source = bytes = null
    try { io.request({op:'cancel',id},{timeout:2000}).catch(()=>{}) } catch (_) {}
  }
  function end(message,reply) {
    if (!active) return
    if (message && sendingAt!=null) stop()
    else { active=false; clearLead(); source=bytes=null }
    finish(message,reply)
  }
  function rpc(msg,fn) {
    if (!active) return
    try {
      io.request({...msg,id},{timeout:12500}).then(r=>{
        if (!active) return
        if (r.code && /^[a-f0-9]{12}$/.test(r.code)) return end('',{code:r.code})
        if (r.error) return end(r.error)
        fn(r)
      }).catch(()=>end('Open Zepp'))
    } catch (_) { end('Open Zepp') }
  }
  function poll() {
    report(part ? 'Buffering' : 'Asking Muse',-1,undefined,joined ? receivedMs : undefined)
    timer = io.every(()=>{
      io.cancel(timer)
      timer = null
      get(0)
    },part ? 180 : 1200)
  }
  function get(at) {
    if (!at) receivingAt = io.now()
    rpc({op:'get',at},r=>{
      if (r.waiting && !at) return poll()
      if ((r.part!=null || part || r.more) && r.part!==part) return end('Reply order')
      if (!at && !part) joined=r.growing===true
      if ((joined && !growing) || joined!==(r.growing===true)) return end('Reply order')
      if (!r.chunk || r.at !== at || r.total > 131072 || r.total < at+r.chunk.length ||
          r.chunk.length%4 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(r.chunk)) return end('Bad reply')
      if (!at) {
        receivingAt += Math.max(0, r.waitMs || 0)
        bytes = new Uint8Array(r.total/4*3)
      }
      filled = decode(r.chunk,bytes,filled)
      const next = at+r.chunk.length
      // One packet of the following clip is enough to start early.
      if (first && filled>0) startPlayback()
      if (!active) return
      report('Receiving',next/r.total,transferRate(receivedBytes+filled,receiveTime+io.now()-receivingAt),
        joined ? receivedMs+r.ms*next/r.total : undefined)
      if (next < r.total) return get(next)
      if (filled > bytes.length || !(r.ms > 0 && r.ms <= 16000)) return end('Bad reply')
      if (joined) {
        const data=bytes.buffer.slice(0,filled)
        try {
          if (!part) io.writeVoice(data)
          else {
            try { io.appendVoice(data,receivedBytes) }
            catch (err) {
              // Some firmware may lock an open source. Retry only an untouched file.
              if (io.size(VOICE_FILE)!==receivedBytes || !releaseFile || !releaseFile()) throw err
              io.appendVoice(data,receivedBytes)
            }
          }
          if (io.size(VOICE_FILE)!==receivedBytes+filled) throw Error()
        } catch (_) { return end('Save failed') }
        receivedBytes+=filled
        receivedMs+=r.ms
        receiveTime+=Math.max(0,io.now()-receivingAt)
        const clip={path:VOICE_FILE,growing:true,bytes:receivedBytes,ms:receivedMs,relayMs:r.relayMs}
        if (!r.more) return end('',clip)
        bytes=null
        filled=0
        part++
        onPart(clip)
        if (active) get(0)
        return
      }
      if (r.more || part) {
        // Limits apply to each independently playable file, not to the full answer.
        if (!streaming || filled>98304) return end('Bad reply')
        const path=partFile(part)
        try {
          io.writePart(path,bytes.buffer.slice(0,filled))
          if (io.size(path)!==filled) throw Error()
        } catch (_) { return end('Save failed') }
        const clip={path,ms:r.ms,bytes:filled,relayMs:r.relayMs}
        if (!r.more) return end('',clip)
        receivedBytes+=filled
        receiveTime+=Math.max(0,io.now()-receivingAt)
        bytes=null
        filled=0
        part++
        if (part===1) {
          // Give the download a small head start without waiting indefinitely
          // for a slow continuation. A single-file reply never takes this path.
          first=clip
          report('Preparing reply',-1)
          leadTimer=io.every(startPlayback,650)
        } else onPart(clip)
        if (active) get(0)
        return
      }
      try {
        io.writeVoice(bytes.buffer.slice(0,filled))
        if (io.size(VOICE_FILE) !== filled) throw Error()
      } catch (_) { return end('Save failed') }
      end('',{bytes:filled,ms:r.ms,relayMs:r.relayMs})
    })
  }
  function put(offset) {
    const length = Math.min(size-offset,1950)
    let part
    try {
      part = source ? source.subarray(offset,offset+length) : view(io.readChunk(offset,length))
      if (!part || part.length!==length) return end('Read failed')
    } catch (_) { return end('Read failed') }
    const chunk = encode(part)
    const at = offset/3*4
    rpc({op:'put',chunk,at},r=>{
      if (r.waiting && offset+length===size) {
        report('Sending',1,transferRate(size,io.now()-sendingAt,r.waitMs))
        source = null
        return poll()
      }
      if (r.next !== at+chunk.length || offset+1950 >= size) return end('Bad upload')
      report('Sending', (offset+1950)/size,transferRate(offset+1950,io.now()-sendingAt))
      put(offset+1950)
    })
  }
  if (size>MAX_QUESTION) end('Try shorter clip')
  else rpc({op:'start',size,stream:streaming,continuous:streaming,growing},r=>{
    if (!r.ready) return end('Link phone')
    if (!size) return end('Muse ready')
    if (size<=96*1024) {
      source = view(io.read())
      if (!source || source.length !== size) return end('Read failed')
    }
    report('Sending',0)
    sendingAt = io.now()
    put(0)
  })
  return stop
}
