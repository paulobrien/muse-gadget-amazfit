import { MAX_QUESTION, view } from './packet.js'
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
export function startVoice(io,size,report,finish) {
  const id = (io.now()+ ++serial) >>> 0
  let active = true, source, bytes, timer, filled = 0
  let sendingAt, receivingAt
  function stop() {
    if (!active) return
    active = false
    if (timer != null) io.cancel(timer)
    source = bytes = null
    try { io.request({op:'cancel',id},{timeout:2000}).catch(()=>{}) } catch (_) {}
  }
  function end(message,reply) {
    if (!active) return
    active = false
    source = bytes = null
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
    report('Asking Muse',-1)
    timer = io.every(()=>{
      io.cancel(timer)
      timer = null
      get(0)
    },1200)
  }
  function get(at) {
    if (!at) receivingAt = io.now()
    rpc({op:'get',at},r=>{
      if (r.waiting && !at) return poll()
      if (!r.chunk || r.at !== at || r.total > 131072 || r.total < at+r.chunk.length ||
          r.chunk.length%4 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(r.chunk)) return end('Bad reply')
      if (!at) {
        receivingAt += Math.max(0, r.waitMs || 0)
        bytes = new Uint8Array(r.total/4*3)
      }
      filled = decode(r.chunk,bytes,filled)
      const next = at+r.chunk.length
      report('Receiving',next/r.total,transferRate(filled,io.now()-receivingAt))
      if (next < r.total) return get(next)
      if (filled > bytes.length || !(r.ms > 0 && r.ms <= 16000)) return end('Bad reply')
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
  else rpc({op:'start',size},r=>{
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
