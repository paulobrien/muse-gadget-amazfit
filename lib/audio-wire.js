import { MAX_QUESTION, view } from './packet.js'

// ZML 0.0.50 fragments after 3518 bytes. Use a multiple of three so the
// phone can concatenate encoded uploads for the existing HTTPS endpoint.
export const AUDIO_BYTES=3456
const HEADER=32
const PUT=1, GET=2, ACK=3, DATA=4, WAIT=5, ERROR=6, FINISH=7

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

// Big-endian header: MV, version, type, turn, byte offset, part number,
// total bytes, duration, phone wait, relay duration and flags.
function frame(kind,id,at,part,payload) {
  const bytes=new Uint8Array(HEADER+(payload ? payload.length : 0))
  const v=new DataView(bytes.buffer)
  bytes.set([77,86,1,kind])
  v.setUint32(4,id)
  v.setUint32(8,at)
  v.setUint32(12,part)
  if (payload) bytes.set(payload,HEADER)
  return v
}

function read(data) {
  const bytes=view(data)
  if (!bytes || bytes.length<HEADER || bytes.length>HEADER+AUDIO_BYTES+(bytes[3]===DATA && (bytes[30]&8) ? 8 : 0) ||
      bytes[0]!==77 || bytes[1]!==86 || bytes[2]!==1) throw Error('Invalid frame')
  const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  return {v,kind:bytes[3],id:v.getUint32(4),at:v.getUint32(8),part:v.getUint32(12),chunk:bytes.subarray(HEADER)}
}

export function audioRequest(id,msg) {
  const v=frame(msg.op==='put'?PUT:GET,id,msg.at,msg.part || 0,msg.chunk)
  if (msg.op==='put' && msg.packedSize) v.setUint32(16,msg.packedSize)
  return v.buffer
}

// Only the phone converts between binary BLE and the relay's Base64 offsets.
export function phoneRequest(data) {
  const {v,kind,id,at,part,chunk}=read(data)
  if (at%AUDIO_BYTES || (kind===GET ? chunk.length!==0 : kind!==PUT || !chunk.length || part!==0)) {
    throw Error('Invalid request')
  }
  const msg={op:kind===PUT?'put':'get',id,at:at/3*4,part,binary:1,limit:AUDIO_BYTES/3*4}
  if (kind===PUT) {
    msg.packedSize=v.getUint32(16)
    msg.rawLength=chunk.length
    msg.chunk=encode(chunk)
  }
  return msg
}

export function phoneResponse(msg,result) {
  const at=msg.at/4*3
  if (result.error) {
    const text=String(result.error).slice(0,60)
    const codes=new Uint8Array(text.length)
    for (let i=0;i<codes.length;i++) codes[i]=text.charCodeAt(i)
    return frame(ERROR,msg.id,at,msg.part,codes).buffer
  }
  if (result.finished && msg.op==='get' && at===0) {
    const v=frame(FINISH,msg.id,0,msg.part)
    v.setUint32(26,result.relayMs)
    if (result.followUp===true) v.setUint8(30,32)
    return v.buffer
  }
  const kind=result.waiting ? WAIT : msg.op==='put' ? ACK : DATA
  let payload
  if (kind===DATA) {
    const chunk=result.chunk
    if (!chunk || chunk.length>msg.limit || chunk.length%4 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(chunk) ||
        result.part!==msg.part || result.at!==msg.at) throw Error('Invalid reply')
    const decoded=new Uint8Array(chunk.length/4*3)
    payload=decoded.subarray(0,decode(chunk,decoded,0))
  }
  const seal=kind===DATA && result.seal
  if (seal) {
    if (!result.growing || !Number.isInteger(seal.bytes) || seal.bytes<9 || seal.bytes>0xffffffff ||
        !Number.isInteger(seal.crc) || seal.crc<0 || seal.crc>0xffffffff) throw Error('Invalid seal')
    const tagged=new Uint8Array(payload.length+8)
    const meta=new DataView(tagged.buffer)
    meta.setUint32(0,seal.bytes)
    meta.setUint32(4,seal.crc)
    tagged.set(payload,8)
    payload=tagged
  }
  const v=frame(kind,msg.id,at,msg.part,payload)
  v.setUint32(22,Math.max(0,result.waitMs || 0))
  if (kind===ACK) v.setUint32(16,result.next/4*3)
  if (kind===DATA) {
    v.setUint32(16,result.rawSize)
    v.setUint16(20,result.ms)
    v.setUint32(26,result.relayMs==null ? 0xffffffff : result.relayMs)
    // Bits 7:6 encode separate, short quiet, continuous speech, long quiet.
    // A forced cut is joinable but never signals silence to trim.
    const cut=!seal || !seal.join ? 0 : seal.noTrim ? 128 : seal.longPause ? 192 : 64
    v.setUint8(30,(result.more ? 1 : 0) | (result.growing ? 2 : 0) | (result.packed ? 4 : 0) | (seal ? 8 : 0) | (seal && seal.response===true ? 16 : 0) | (!result.more && result.followUp===true ? 32 : 0) | cut)
  }
  return v.buffer
}

export function watchResponse(turn,msg,data) {
  let {v,kind,id,at,part,chunk}=read(data)
  if (turn!==id || msg.at!==at || (msg.part || 0)!==part) throw Error('Wrong transfer')
  if (kind===ERROR) {
    let error=''
    for (let i=0;i<Math.min(60,chunk.length);i++) error+=String.fromCharCode(chunk[i])
    return {error:error || 'Link lost'}
  }
  if (kind===FINISH && msg.op==='get' && !at && !chunk.length) return {finished:true,relayMs:v.getUint32(26),followUp:!!(v.getUint8(30)&32)}
  const waitMs=v.getUint32(22)
  if (kind===WAIT && !chunk.length) return {waiting:true,waitMs}
  const total=v.getUint32(16)
  if (kind===ACK && msg.op==='put' && !chunk.length) return {next:total}
  let seal
  if (kind===DATA && (v.getUint8(30)&8)) {
    if (chunk.length<9 || !(v.getUint8(30)&2)) throw Error('Invalid seal')
    seal={bytes:v.getUint32(HEADER),crc:v.getUint32(HEADER+4)}
    if (v.getUint8(30)&16) seal.response=true
    const cut=v.getUint8(30)&192
    if (cut) seal.join=true
    if (cut===128) seal.noTrim=true
    if (cut===192) seal.longPause=true
    chunk=chunk.subarray(8)
  }
  if (kind!==DATA || msg.op!=='get' || !chunk.length || total>98304 ||
      chunk.length!==Math.min(AUDIO_BYTES,total-at)) throw Error('Bad payload')
  const flags=v.getUint8(30),relay=v.getUint32(26)
  return {chunk,part,at,total,waitMs,...((flags&33)===32 ? {followUp:true} : {}),...(seal ? {seal} : {}),ms:v.getUint16(20),more:!!(flags&1),
    growing:!!(flags&2),packed:!!(flags&4),relayMs:relay===0xffffffff ? undefined : relay}
}

// Question uploads only. The decoder skips Zepp's four-byte final range.
// Stream one BLE block at a time, even for files larger than the watch heap.
// A zero length prefix introduces a two-byte length for packets over 255.
export function questionReader(io,source,base,size,packedSize) {
  let data=source, origin=0, pos=0, sent=0, cursor=0, limit=0, headerEnd=0
  function next() {
    if (size-pos<10) throw Error('Missing record')
    if (!data || data.length-(pos-origin)<Math.min(1283,size-pos)) {
      const length=Math.min(4096,size-pos)
      data=view(io.readChunk(base+pos,length))
      if (!data || data.length!==length) throw Error('Short read')
      origin=pos
    }
    const i=pos-origin, n=data[i+2]*256+data[i+3]
    if (data[i] || data[i+1] || n<2 || n>1275 || pos+8+n>size) throw Error('Invalid record')
    // Reuse the zero high byte and length bytes in the source header.
    cursor=i+(n<=255 ? 3 : 1)
    headerEnd=i+4
    limit=i+8+n
    pos+=8+n
  }
  return (offset,length)=>{
    if (offset!==sent || sent+length>packedSize) throw Error('Upload order')
    const out=new Uint8Array(length)
    for (let at=0;at<length;) {
      if (cursor===limit) next()
      const count=Math.min(length-at,(cursor<headerEnd ? headerEnd : limit)-cursor)
      out.set(data.subarray(cursor,cursor+count),at)
      cursor+=count
      if (cursor===headerEnd) cursor+=4
      at+=count
    }
    sent+=length
    if (sent===packedSize && (pos!==size || cursor!==limit)) throw Error('Trailing record')
    return out
  }
}

// Restore Zepp framing for the unchanged relay. Only the ignored range
// field is zero-filled. Local playback and every reply retain their ranges.
export function restoreQuestion(packed,size) {
  if (!Number.isInteger(size) || size<10 || size>MAX_QUESTION || packed.length>=size) throw Error('Invalid size')
  const raw=new Uint8Array(size)
  let out=0
  for (let i=0;i<packed.length;) {
    let n=packed[i++]
    if (!n) {
      if (i+2>packed.length) throw Error('Short length')
      n=packed[i++]*256+packed[i++]
      if (n<=255) throw Error('Invalid length')
    }
    if (n<2 || n>1275 || i+n>packed.length || out+8+n>size) throw Error('Invalid packet')
    raw[out+2]=n>>8
    raw[out+3]=n&255
    raw.set(packed.subarray(i,i+n),out+8)
    out+=8+n
    i+=n
  }
  if (out!==size) throw Error('Short question')
  return raw
}

// Each Zepp Opus record starts with a big-endian 32-bit payload length
// followed by a 4-byte final range. Omit three zero bytes on the wire
// only if every length fits one byte. Never change the encoded samples.
export function packLengths(raw) {
  if (raw.length>32768 || raw.length<9) return null
  const packed=new Uint8Array(raw.length)
  packed[0]=raw.length>>8
  packed[1]=raw.length
  let out=2
  for (let i=0;i<raw.length;) {
    const n=raw[i+3]
    if (raw[i] || raw[i+1] || raw[i+2] || !n || i+8+n>raw.length) return null
    packed.set(raw.subarray(i+3,i+8+n),out)
    out+=5+n
    i+=8+n
  }
  return packed.subarray(0,out)
}

export function restoreLengths(packed) {
  const length=(packed[0]<<8)|packed[1]
  if (length<9 || length>32768 || packed.length>=length) throw Error('Invalid size')
  const raw=new Uint8Array(length)
  let out=0
  for (let i=2;i<packed.length;) {
    const n=packed[i]
    if (!n || i+5+n>packed.length || out+8+n>length) throw Error('Invalid packet')
    raw.set(packed.subarray(i,i+5+n),out+3)
    i+=5+n
    out+=8+n
  }
  if (out!==length) throw Error('Short reply')
  return raw
}
