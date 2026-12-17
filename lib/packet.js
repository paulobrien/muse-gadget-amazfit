// Voice uses chunked file reads for larger questions. The echo test buffers both copies.
export const MAX_QUESTION = 288 * 1024
// Keep a request comfortably inside ZML's single-fragment payload budget.
// Header: magic, protocol, direction, transfer ID (32 bits), sequence (16 bits).
export const CHUNK = 3072
export const HEADER = 10
const OUT = 1
const BACK = 2

export function view(data) {
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  if (data && data.buffer instanceof ArrayBuffer && typeof data.byteLength === 'number') {
    return new Uint8Array(data.buffer, data.byteOffset || 0, data.byteLength)
  }
  return null
}

export function packet(id, seq, audio) {
  const frame = new Uint8Array(HEADER + audio.length)
  frame.set([77, 77, 1, OUT, id >>> 24, id >>> 16, id >>> 8, id, seq >>> 8, seq])
  frame.set(audio, HEADER)
  return frame
}

function valid(bytes, direction) {
  return bytes && bytes.length >= HEADER && bytes.length <= HEADER + CHUNK &&
    bytes[0] === 77 && bytes[1] === 77 && bytes[2] === 1 && bytes[3] === direction &&
    ((bytes[8] === 0 && bytes[9] === 0) === (bytes.length === HEADER))
}

// The phone changes only the direction byte. No audio is stored between requests.
export function echo(data) {
  const bytes = view(data)
  if (!valid(bytes, OUT)) return null
  const reply = new Uint8Array(bytes.length)
  reply.set(bytes)
  reply[3] = BACK
  return reply.buffer
}

export function unpack(sent, data) {
  const bytes = view(data)
  if (!valid(bytes, BACK) || bytes.length !== sent.length) return null
  for (let i = 0; i < sent.length; i++) {
    if (i !== 3 && sent[i] !== bytes[i]) return null
  }
  return bytes.subarray(HEADER)
}
