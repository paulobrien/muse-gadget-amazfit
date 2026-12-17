import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CHUNK, HEADER, echo, packet, unpack } from '../lib/packet.js'
import { startBridge, MAX_BYTES, RETURN_FILE } from '../lib/bridge.js'

test('the companion rejects unknown, oversized, reversed and malformed messages', () => {
  const good = packet(5, 1, Uint8Array.of(0, 255))
  for (const bad of [null, {}, new ArrayBuffer(1), new ArrayBuffer(HEADER),
    echo(good), packet(1, 0, Uint8Array.of(3)), packet(7, 1, new Uint8Array(0)),
    packet(7, 1, new Uint8Array(CHUNK + 1))]) assert.equal(echo(bad), null)
  assert.equal(unpack(good, echo(packet(6, 1, good.subarray(HEADER)))), null)
  assert.equal(unpack(good, echo(packet(5, 2, good.subarray(HEADER)))), null)
  const padded = new Uint8Array(50)
  padded.set(good, 11)
  assert.deepEqual(unpack(good, echo(padded.subarray(11, 11 + good.length))), good.subarray(HEADER))
})

test('transfer boundaries include exact multiples and a final single byte', async () => {
  for (const length of [1, CHUNK, CHUNK + 1, MAX_BYTES, MAX_BYTES + 1]) {
    const source = Uint8Array.from({ length }, (_, i) => i % 256)
    let file, packets = 0, confirmed = 0
    const err = await new Promise(resolve => startBridge({
      now: () => 1,
      read: path => path === RETURN_FILE ? file : source,
      writeReturn: data => { file = data },
      request: async data => { packets++; return echo(data) }
    }, length, n => { confirmed = n }, resolve))
    if (length > MAX_BYTES) {
      assert.equal(err, 'Try shorter clip')
      assert.equal(packets, 0)
    } else {
      assert.equal(err, '')
      assert.equal(confirmed, length)
      assert.equal(packets, 1 + Math.ceil(length / CHUNK))
      assert.deepEqual(new Uint8Array(file), source)
    }
  }
})
