import { CHUNK, packet, unpack, view } from './packet.js'

export const RETURN_FILE = 'mic-return.opus'
export const MAX_BYTES = 96 * 1024
let serial = 0

// Probe the phone before reading audio. Backpressure is one request in flight.
// Late replies after cancellation must never start a new send or write a file.
export function startBridge(io, size, report, finish) {
  let active = true
  let source, returned, offset = 0
  const id = (io.now() + ++serial) >>> 0

  function stop() {
    active = false
    source = returned = null
  }

  function end(message) {
    if (!active) return
    stop()
    finish(message)
  }

  function save() {
    try {
      io.writeReturn(returned.buffer)
      const disk = view(io.read(RETURN_FILE))
      if (!disk || disk.length !== size) return end('Save failed')
      for (let i = 0; i < size; i++) {
        if (disk[i] !== source[i]) return end('File mismatch')
      }
    } catch (_) { return end('Save failed') }
    end('')
  }

  function exchange(seq) {
    if (!active) return
    const payload = seq ? source.subarray(offset, offset + CHUNK) : new Uint8Array(0)
    const sent = packet(id, seq, payload)
    const failed = () => end(seq ? 'Link lost' : 'Open Zepp')
    try {
      io.request(sent.buffer, { contentType: 'bin', dataType: 'bin', timeout: 10000 })
        .then(data => {
          if (!active) return
          const part = unpack(sent, data)
          if (!part) return end('Bad reply')
          if (!seq) {
            try {
              source = view(io.read())
              if (!source || source.length !== size) return end('Read failed')
              returned = new Uint8Array(size)
            } catch (_) { return end('Read failed') }
          } else {
            returned.set(part, offset)
            offset += part.length
          }
          report(offset, size)
          if (!active) return
          if (offset === size) return save()
          exchange(seq + 1)
        }).catch(failed)
    } catch (_) { failed() }
  }

  if (size <= 0 || size > MAX_BYTES) end('Try shorter clip')
  else exchange(0)
  return stop
}
