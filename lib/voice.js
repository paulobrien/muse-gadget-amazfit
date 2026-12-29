import { questionRange } from './activity.js'
import { MAX_QUESTION, view } from './packet.js'
export const partFile = n=>'muse-voice-'+n+'.opus'
export const VOICE_FILE = 'muse-reply.opus'
import { AUDIO_BYTES, audioRequest, watchResponse, questionReader, packLengths, restoreLengths, encode, decode } from './audio-wire.js'
export { encode, decode }

// Binary audio is negotiated once, before any upload. Never retry a submitted
// question in a different format if the link drops mid-turn.
// Decimal kB/s of audio payload. Only subtract durations measured entirely
// on the phone, since the two devices may have different wall clocks.
export function transferRate(bytes, elapsed, waitMs = 0) {
  const ms = elapsed - Math.max(0,waitMs)
  return ms > 0 && bytes > 0 ? bytes / ms : 0
}

// CRC-32 matches zlib over the original Opus records after unpacking.
let table
export function checksum(crc,data) {
  if (!table) {
    table=new Uint32Array(256)
    for(let i=0;i<256;i++) {
      let x=i
      for(let j=0;j<8;j++) x=(x>>>1)^((x&1)?0xedb88320:0)
      table[i]=x
    }
  }
  let x=~crc
  for(let i=0;i<data.length;i++) x=table[(x^data[i])&255]^(x>>>8)
  return (~x)>>>0
}

// Local capability check only. File visibility varies by watch firmware.
// Sample complete records, then compare the exact prefix after Stop. No
// speculative upload or speech decisions, even on a positive result.
export function micProbe(io) {
  let at=0, ms=0, reads=0, hash=0, last=0, gap=0, bad=false
  function sample(now) {
    if (bad || now>8500 || at>=24576) return
    try {
      const n=Math.min(4096,io.size()-at)
      if (n<10) return
      const b=view(io.readChunk(at,n))
      if (!b || b.length!==n) return
      let pos=0
      while (pos+10<=n) {
        const len=b[pos+2]*256+b[pos+3]
        if (b[pos] || b[pos+1] || len<2 || len>1275 || pos+8+len>n) break
        const toc=b[pos+8], config=toc>>3
        if ((toc&7)!==0 || config>=16) break
        ms+=config<12 ? [10,20,40,60][config&3] : (config&1 ? 20 : 10)
        pos+=8+len
      }
      if (!pos) return
      hash=checksum(hash,b.subarray(0,pos))
      gap=Math.max(gap,now-last)
      last=now
      at+=pos
      reads++
    } catch (_) { bad=true }
  }
  function result(duration) {
    if (duration<3000) return ''
    const until=Math.min(8500,duration)
    if (bad || reads<4 || gap>1100 || ms>until+200 || until-ms>1100 || until-last>1000)
      return 'Mic buffered'
    try {
      let final=0
      for (let i=0;i<at;i+=4096) {
        const n=Math.min(4096,at-i)
        const bytes=view(io.readChunk(i,n))
        if (!bytes || bytes.length!==n) return 'Mic buffered'
        final=checksum(final,bytes)
      }
      return final===hash ? 'Mic live' : 'Mic changed'
    } catch (_) { return 'Mic buffered' }
  }
  return {sample,result}
}

let serial = 0
export function startVoice(io,size,report,finish,onLead,conversation) {
  const id = (io.now()+ ++serial) >>> 0
  let active = true, source, bytes, timer, filled = 0
  const stats={}
  const began=io.now()
  const rx=io.activeVoice ? {phoneWaitMs:0,maxPhoneWaitMs:0,maxTransferMs:0,batches:0} : null
  let offsetBase=0, readPacked
  let sendingAt, receivingAt, part=0, receivedBytes=0, receiveTime=0
  // Only verified, immutable files reach the player. A Muse response
  // boundary needs no next-file reserve, unlike a quiet mid-sentence join.
  let early=false, multi=false, fileBytes=0, fileMs=0, crc=0, released=0, seal
  const streaming=typeof io.writePart==='function'
  const growing=streaming && typeof io.appendVoice==='function'
  let packedSize=0, joined, receivedMs=0, binary=false, packed=false, wireBytes=0
  const parts=[]
  let writing=false, reserve=1600, closedAt=0
  // Restrict the shorter reserve to a link demonstrably keeping up with
  // this reply. Include provider delays in cadence, exclude them in rate.
  function playable() {
    if (released+1<parts.length || (seal && seal.response)) return true
    if (!io.activeVoice || !multi) return fileMs>=reserve
    // Once playback starts, queue each verified successor immediately.
    // Waiting again here can introduce a gap after the previous COMPLETE.
    if (released || fileMs>=1600) return true
    if (fileMs<800) return false
    const age=io.now()-closedAt
    const rate=transferRate(wireBytes,receiveTime)
    return age>=0 && age<=fileMs+100 && rate>=2.2 &&
      receiveTime<=receivedMs*0.8 && parts[0].ms+fileMs>=2600
  }
  function stop() {
    if (!active) return
    active = false
    if (writing && io.eraseReply) {
      try { io.eraseReply() } catch (_) {}
    }
    if (timer != null) io.cancel(timer)
    readPacked = source = bytes = null
    try { io.request({op:'cancel',id},{timeout:2000}).catch(()=>{}) } catch (_) {}
  }
  function end(message,reply) {
    if (!active) return
    if (message && sendingAt!=null) stop()
    else { active=false; source=bytes=null }
    if (rx && reply && reply.bytes) reply.rx=rx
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
    const requestedAt=io.now()
    if (!at) receivingAt = requestedAt
    rpc({op:'get',at,...(binary ? {part} : {})},r=>{
      // Exclude the initial wait for Muse. After the first audio, measure
      // time the phone spent awaiting /result separately from the rest
      // of each watch request (BLE, processing and scheduling combined).
      if (rx && (part || at)) {
        const wait=Math.max(0,r.waitMs || 0)
        rx.phoneWaitMs+=wait
        rx.maxPhoneWaitMs=Math.max(rx.maxPhoneWaitMs,wait)
        rx.maxTransferMs=Math.max(rx.maxTransferMs,io.now()-requestedAt-wait)
      }
      if (r.waiting && !at) return poll()
      if (r.finished) {
        if (!multi || at || fileBytes || !parts.length || released!==parts.length || !seal || !seal.response)
          return end('Missing ending')
        return end('',{ms:receivedMs,bytes:receivedBytes,relayMs:r.relayMs,followUp:r.followUp===true,turn:id,parts,index:0})
      }
      if ((r.part!=null || part || r.more) && r.part!==part) return end('Reply order')
      if (!at && !part) joined=r.growing===true
      if ((joined && !growing) || joined!==(r.growing===true)) return end('Reply order')
      if (!r.chunk || r.at !== at || r.total > 131072 || r.total < at+r.chunk.length ||
          (!binary && (r.chunk.length%4 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(r.chunk)))) return end('Bad reply')
      if (!at) {
        seal=r.seal
        if (seal && seal.join && (!multi || seal.response || !r.more)) return end('Bad seal')
        if (seal && (!early || !joined || (!multi && (seal.response || (parts.length && r.more))))) return end('Bad seal')
        packed=r.packed===true
        if (packed && !(binary && joined)) return end('Bad reply')
        receivingAt += Math.max(0, r.waitMs || 0)
        bytes = new Uint8Array(binary ? r.total : r.total/4*3)
      }
      if (binary) {
        if (!!seal!==!!r.seal || (seal && (seal.bytes!==r.seal.bytes || seal.crc!==r.seal.crc || seal.response!==r.seal.response || seal.join!==r.seal.join || seal.longPause!==r.seal.longPause))) return end('Bad seal')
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
      const path=separate ? partFile(part) : parts.length ? partFile(parts.length-1) : VOICE_FILE
      wireBytes+=filled
      if (packed) {
        try { bytes=restoreLengths(bytes) }
        catch (_) { return end('Bad reply') }
        filled=bytes.length
      }
      const data=bytes.length===filled ? bytes.buffer : bytes.buffer.slice(0,filled)
      if (early && joined) {
        crc=checksum(crc,new Uint8Array(data))
        if (seal && (seal.bytes!==fileBytes+filled || crc!==seal.crc)) return end('Reply damaged')
        if ((parts.length || multi) && !r.more && !seal) return end('Missing ending')
      }
      writing=true
      try {
        if (separate || (parts.length && !fileBytes)) io.writePart(path,data)
        else if (!part) io.writeVoice(data)
        else io.appendVoice(data,fileBytes,path)
        if (io.size(path)!==(separate ? filled : fileBytes+filled)) throw Error()
      } catch (_) { return end('Save failed') }
      fileMs+=r.ms
      fileBytes+=filled
      if (seal && r.more) {
        if (fileMs<(seal.response ? 240 : 1800)) return end('Bad seal')
        // Prefer a full reserve on a slow link. At 10 kbps, 3.2 kB/s
        // already covers roughly twice the packed playback rate.
        const rate=transferRate(wireBytes,receiveTime+io.now()-receivingAt)
        closedAt=io.now()
        reserve=rate>=3.2 && fileMs>=2400 ? 800 : 1600
        parts.push({path,ms:fileMs,bytes:fileBytes,response:!!seal.response,...(io.activeVoice ? {crc,join:!!seal.join,longPause:!!seal.longPause} : {})})
        fileMs=fileBytes=crc=0
      } else if (parts.length && !r.more && joined) {
        parts.push({path,ms:fileMs,bytes:fileBytes,...(io.activeVoice ? {crc} : {})})
      }
      if (separate) parts.push({path,ms:r.ms,bytes:filled})
      if (rx) {
        rx.batches++
        if (seal && parts.length===1) rx.firstVerifiedMs=io.now()-began
        if (seal && parts.length===2) rx.secondVerifiedMs=io.now()-began
      }
      receivedBytes+=filled
      receivedMs+=r.ms
      receiveTime+=Math.max(0,io.now()-receivingAt)
      bytes=null
      filled=0
      if (!r.more) {
        const reply={ms:receivedMs,bytes:receivedBytes,relayMs:r.relayMs,followUp:r.followUp===true,turn:id}
        if (parts.length) { reply.parts=parts; reply.index=0 }
        return end('',reply)
      }
      if (early && joined) {
        while (released<parts.length && playable()) {
          onLead(parts[released++])
          if (!active) return
        }
      }
      part++
      get(0)
    })
  }
  // Two ordered writes can share the link while acknowledgements return.
  // Never submit the final chunk until every earlier offset is confirmed.
  let windowSize=1, nextOffset=0
  const pending=[]
  function upload() {
    const chunkBytes=binary ? AUDIO_BYTES : 1950
    while (active && pending.length<windowSize && nextOffset<size) {
      const offset=nextOffset
      nextOffset=Math.min(size,offset+chunkBytes)
      if (nextOffset===size && pending.length) {
        nextOffset=offset
        return
      }
      const slot={end:nextOffset,ok:false}
      pending.push(slot)
      put(offset,slot)
    }
  }
  function put(offset,slot) {
    const length = Math.min(size-offset,binary ? AUDIO_BYTES : 1950)
    let part
    try {
      part = readPacked ? readPacked(offset,length) : source ? source.subarray(offset,offset+length) : view(io.readChunk(offsetBase+offset,length))
      if (!part || part.length!==length) return end('Read failed')
    } catch (_) { return end('Read failed') }
    const chunk = binary ? part : encode(part)
    const at = binary ? offset : offset/3*4
    rpc({op:'put',chunk,at,...(packedSize ? {packedSize} : {})},r=>{
      if (r.waiting && offset+length===size) {
        report('Sending',1,transferRate(size,io.now()-sendingAt,r.waitMs))
        readPacked = source = null
        return poll(true)
      }
      if (r.next !== at+chunk.length || offset+length >= size) return end('Bad upload')
      slot.ok=true
      while (pending.length && pending[0].ok) {
        const sent=pending.shift().end
        report('Sending',sent/size,transferRate(sent,io.now()-sendingAt))
      }
      upload()
    })
  }
  if (size>MAX_QUESTION) { end('Try shorter clip'); return stop }
  if (size) {
    // Compute the wire length before negotiating it. Local playback and
    // Phone test still use the original file, including any leading silence.
    if (size<=96*1024 && io.read) {
      try { source=view(io.read()) } catch (_) { end('Read failed'); return stop }
      if (!source || source.length!==size) { end('Read failed'); return stop }
    }
    const range=questionRange(io,size,source,stats)
    offsetBase=range.start
    size=range.size
    if (source) source=source.subarray(offsetBase,offsetBase+size)
  }
  rpc({op:'start',size,binary:1,...(conversation || {}),...(stats.packedSize ? {lean:1,recordKbps:stats.recordKbps} : {}),window:2,adaptive:true,compact:1,stream:streaming,continuous:streaming,growing,...(onLead && growing ? {early:true,multi:true,flow:1,...(io.activeVoice ? {overlap:1,quickHead:1,smooth:1} : {})} : {})},r=>{
    if (!r.ready) return end('Link phone')
    if (conversation && !r.chat) return end('Update phone')
    if (!size) return end('Muse ready')
    binary=r.binary===1
    early=!!(binary && onLead && growing && r.early===true)
    multi=early && r.multi===true
    if (binary && r.lean===1 && stats.packedSize) {
      readPacked=questionReader(io,source,offsetBase,size,stats.packedSize)
      packedSize=size=stats.packedSize
      source=null
    } else if (source && binary && r.compact===1 && size<=32768) {
      const small=packLengths(source)
      if (small) {
        source=small
        packedSize=size=small.length
      }
    }
    report('Sending',0)
    sendingAt = io.now()
    windowSize=binary && r.window===2 ? 2 : 1
    upload()
  })
  return stop
}
