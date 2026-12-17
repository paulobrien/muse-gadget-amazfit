import { MAX_QUESTION, view } from './packet.js'
export const partFile = n=>'muse-voice-'+n+'.opus'
export const VOICE_FILE = 'muse-reply.opus'
import { AUDIO_BYTES, audioRequest, watchResponse, packLengths, restoreLengths, encode, decode } from './audio-wire.js'
export { encode, decode }

// Binary audio is negotiated once, before any upload. Never retry a submitted
// question in a different format if the link drops mid-turn.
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
  let sendingAt, receivingAt, part=0, receivedBytes=0, receiveTime=0
  // The wire protocol streams batches to storage. Only end() publishes a
  // playable reply, after the final write and its size check.
  const streaming=typeof io.writePart==='function'
  const growing=streaming && typeof io.appendVoice==='function'
  let packedSize=0, joined, receivedMs=0, binary=false, packed=false, wireBytes=0
  const parts=[]
  let writing=false
  function stop() {
    if (!active) return
    active = false
    if (writing && io.eraseReply) {
      try { io.eraseReply() } catch (_) {}
    }
    if (timer != null) io.cancel(timer)
    source = bytes = null
    try { io.request({op:'cancel',id},{timeout:2000}).catch(()=>{}) } catch (_) {}
  }
  function end(message,reply) {
    if (!active) return
    if (message && sendingAt!=null) stop()
    else { active=false; source=bytes=null }
    finish(message,reply)
  }
  function rpc(msg,fn) {
    if (!active) return
    try {
      const request=binary ? audioRequest(id,msg) : {...msg,id}
      const options=binary ? {contentType:'bin',dataType:'bin',timeout:12500} : {timeout:12500}
      io.request(request,options).then(r=>{
        if (!active) return
        if (binary) {
          try { r=watchResponse(id,msg,r) }
          catch (_) { return end('Bad reply') }
        }
        if (r.code && /^[a-f0-9]{12}$/.test(r.code)) return end('',{code:r.code})
        if (r.error) return end(r.error)
        fn(r)
      }).catch(()=>end('Open Zepp'))
    } catch (_) { end('Open Zepp') }
  }
  function poll(first=false) {
    report(part ? 'Receiving' : 'Asking Muse',-1,undefined,part ? receivedMs : undefined)
    // /result already holds a poll open for up to 3.5 seconds. Ask as
    // soon as /turn is accepted and back off briefly only on an empty poll.
    if (first) return get(0)
    timer = io.every(()=>{
      io.cancel(timer)
      timer = null
      get(0)
    },120)
  }
  function get(at) {
    if (!at) receivingAt = io.now()
    rpc({op:'get',at,...(binary ? {part} : {})},r=>{
      if (r.waiting && !at) return poll()
      if ((r.part!=null || part || r.more) && r.part!==part) return end('Reply order')
      if (!at && !part) joined=r.growing===true
      if ((joined && !growing) || joined!==(r.growing===true)) return end('Reply order')
      if (!r.chunk || r.at !== at || r.total > 131072 || r.total < at+r.chunk.length ||
          (!binary && (r.chunk.length%4 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(r.chunk)))) return end('Bad reply')
      if (!at) {
        packed=r.packed===true
        if (packed && !(binary && joined)) return end('Bad reply')
        receivingAt += Math.max(0, r.waitMs || 0)
        bytes = new Uint8Array(binary ? r.total : r.total/4*3)
      }
      if (binary) {
        if (bytes.length!==r.total || filled!==at || packed!==(r.packed===true)) return end('Bad reply')
        bytes.set(r.chunk,at)
        filled+=r.chunk.length
      } else filled = decode(r.chunk,bytes,filled)
      const next = at+r.chunk.length
      if (!(r.ms > 0 && r.ms <= 16000)) return end('Bad reply')
      report('Receiving',-1,transferRate(wireBytes+filled,receiveTime+io.now()-receivingAt),
        receivedMs+r.ms*next/r.total)
      if (!active) return
      if (next < r.total) return get(next)
      if (!filled || filled>bytes.length || filled>98304) return end('Bad reply')
      const separate=!joined && (r.more || part>0)
      if (separate && !streaming) return end('Bad reply')
      const path=separate ? partFile(part) : VOICE_FILE
      wireBytes+=filled
      if (packed) {
        try { bytes=restoreLengths(bytes) }
        catch (_) { return end('Bad reply') }
        filled=bytes.length
      }
      const data=bytes.length===filled ? bytes.buffer : bytes.buffer.slice(0,filled)
      writing=true
      try {
        if (separate) io.writePart(path,data)
        else if (!part) io.writeVoice(data)
        else io.appendVoice(data,receivedBytes)
        if (io.size(path)!==(separate ? filled : receivedBytes+filled)) throw Error()
      } catch (_) { return end('Save failed') }
      // Legacy servers send independent encoded files. Queue those until
      // the complete set is present too. Current replies use just one file.
      if (separate) parts.push({path,ms:r.ms,bytes:filled})
      receivedBytes+=filled
      receivedMs+=r.ms
      receiveTime+=Math.max(0,io.now()-receivingAt)
      bytes=null
      filled=0
      if (!r.more) {
        const reply={ms:receivedMs,bytes:receivedBytes,relayMs:r.relayMs,turn:id}
        if (separate) { reply.parts=parts; reply.index=0 }
        return end('',reply)
      }
      part++
      get(0)
    })
  }
  function put(offset) {
    const length = Math.min(size-offset,binary ? AUDIO_BYTES : 1950)
    let part
    try {
      part = source ? source.subarray(offset,offset+length) : view(io.readChunk(offset,length))
      if (!part || part.length!==length) return end('Read failed')
    } catch (_) { return end('Read failed') }
    const chunk = binary ? part : encode(part)
    const at = binary ? offset : offset/3*4
    rpc({op:'put',chunk,at,...(packedSize ? {packedSize} : {})},r=>{
      if (r.waiting && offset+length===size) {
        report('Sending',1,transferRate(size,io.now()-sendingAt,r.waitMs))
        source = null
        return poll(true)
      }
      if (r.next !== at+chunk.length || offset+length >= size) return end('Bad upload')
      report('Sending', (offset+length)/size,transferRate(offset+length,io.now()-sendingAt))
      put(offset+length)
    })
  }
  if (size>MAX_QUESTION) end('Try shorter clip')
  else rpc({op:'start',size,binary:1,compact:1,stream:streaming,continuous:streaming,growing},r=>{
    if (!r.ready) return end('Link phone')
    if (!size) return end('Muse ready')
    binary=r.binary===1
    if (size<=96*1024) {
      source = view(io.read())
      if (!source || source.length !== size) return end('Read failed')
      if (binary && r.compact===1 && size<=32768) {
        const small=packLengths(source)
        if (small) {
          source=small
          packedSize=size=small.length
        }
      }
    }
    report('Sending',0)
    sendingAt = io.now()
    put(0)
  })
  return stop
}
