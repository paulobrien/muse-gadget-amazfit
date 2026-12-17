import { view } from './packet.js'

// ZML 0.0.50 fragments after 3518 bytes. Use a multiple of three so the
// phone can concatenate encoded uploads for the existing HTTPS endpoint.
export const AUDIO_BYTES=3456
const HEADER=32
const PUT=1, GET=2, ACK=3, DATA=4, WAIT=5, ERROR=6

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
  if (!bytes || bytes.length<HEADER || bytes.length>HEADER+AUDIO_BYTES ||
      bytes[0]!==77 || bytes[1]!==86 || bytes[2]!==1) throw Error('Invalid frame')
  const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  return {v,kind:bytes[3],id:v.getUint32(4),at:v.getUint32(8),part:v.getUint32(12),chunk:bytes.subarray(HEADER)}
}

export function audioRequest(id,msg) {
  return frame(msg.op==='put'?PUT:GET,id,msg.at,msg.part || 0,msg.chunk).buffer
}

// Only the phone converts between binary BLE and the relay's Base64 offsets.
export function phoneRequest(data) {
  const {kind,id,at,part,chunk}=read(data)
  if (at%AUDIO_BYTES || (kind===GET ? chunk.length!==0 : kind!==PUT || !chunk.length || part!==0)) {
    throw Error('Invalid request')
  }
  const msg={op:kind===PUT?'put':'get',id,at:at/3*4,part,binary:1,limit:AUDIO_BYTES/3*4}
  if (kind===PUT) {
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
  const kind=result.waiting ? WAIT : msg.op==='put' ? ACK : DATA
  let payload
  if (kind===DATA) {
    const chunk=result.chunk
    if (!chunk || chunk.length>msg.limit || chunk.length%4 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(chunk) ||
        result.part!==msg.part || result.at!==msg.at) throw Error('Invalid reply')
    const decoded=new Uint8Array(chunk.length/4*3)
    payload=decoded.subarray(0,decode(chunk,decoded,0))
  }
  const v=frame(kind,msg.id,at,msg.part,payload)
  v.setUint32(22,Math.max(0,result.waitMs || 0))
  if (kind===ACK) v.setUint32(16,result.next/4*3)
  if (kind===DATA) {
    v.setUint32(16,result.rawSize)
    v.setUint16(20,result.ms)
    v.setUint32(26,result.relayMs==null ? 0xffffffff : result.relayMs)
    v.setUint8(30,(result.more ? 1 : 0) | (result.growing ? 2 : 0))
  }
  return v.buffer
}

export function watchResponse(turn,msg,data) {
  const {v,kind,id,at,part,chunk}=read(data)
  if (turn!==id || msg.at!==at || (msg.part || 0)!==part) throw Error('Wrong transfer')
  if (kind===ERROR) {
    let error=''
    for (let i=0;i<Math.min(60,chunk.length);i++) error+=String.fromCharCode(chunk[i])
    return {error:error || 'Link lost'}
  }
  const waitMs=v.getUint32(22)
  if (kind===WAIT && !chunk.length) return {waiting:true,waitMs}
  const total=v.getUint32(16)
  if (kind===ACK && msg.op==='put' && !chunk.length) return {next:total}
  if (kind!==DATA || msg.op!=='get' || !chunk.length || total>98304 ||
      chunk.length!==Math.min(AUDIO_BYTES,total-at)) throw Error('Bad payload')
  const flags=v.getUint8(30),relay=v.getUint32(26)
  return {chunk,part,at,total,waitMs,ms:v.getUint16(20),more:!!(flags&1),
    growing:!!(flags&2),relayMs:relay===0xffffffff ? undefined : relay}
}
