import {test} from 'node:test'
import assert from 'node:assert/strict'
import {AUDIO_BYTES,audioRequest,phoneRequest,phoneResponse,watchResponse} from '../lib/audio-wire.js'

const id=0xff012345

test('binary audio survives frame boundaries, padding and high-bit turn IDs',()=>{
  for (const size of [1,2,3,1950,3455,3456,3457,3458,7209,98304]) {
    const source=Buffer.from(Uint8Array.from({length:size},(_,i)=>i%256))
    let encoded=''
    const received=[]
    for (let at=0;at<size;at+=AUDIO_BYTES) {
      const chunk=source.subarray(at,at+AUDIO_BYTES)
      const put={op:'put',at,chunk}
      const packet=audioRequest(id,put)
      assert.ok(packet.byteLength<=3518)
      const request=phoneRequest(packet)
      assert.equal(request.at,encoded.length)
      encoded+=request.chunk
      const ack=phoneResponse(request,encoded.length*3/4>=size ? {waiting:true,waitMs:90} : {next:encoded.length})
      const result=watchResponse(id,put,ack)
      if (at+chunk.length===size) assert.equal(result.waitMs,90)
      else assert.equal(result.next,at+chunk.length)

      const get={op:'get',at,part:67}
      const msg=phoneRequest(audioRequest(id,get))
      const data=phoneResponse(msg,{part:67,rawSize:size,at:msg.at,ms:1600,growing:true,more:true,
        relayMs:80571,waitMs:1440,chunk:chunk.toString('base64')})
      assert.ok(data.byteLength<=3518)
      const response=watchResponse(id,get,data)
      assert.equal(response.relayMs,80571)
      assert.equal(response.waitMs,1440)
      assert.equal(response.ms,1600)
      assert.equal(response.growing,true)
      assert.equal(response.more,true)
      received.push(response.chunk)
    }
    assert.equal(encoded,source.toString('base64'))
    assert.deepEqual(Buffer.concat(received),source)
  }
})

test('reject stale, misordered and truncated audio frames and pass through service errors',()=>{
  const get={op:'get',at:0,part:8}
  const msg=phoneRequest(audioRequest(id,get))
  const data=phoneResponse(msg,{at:0,rawSize:3,ms:800,chunk:'YWJj',part:8})
  assert.throws(()=>watchResponse(id-1,get,data))
  assert.throws(()=>watchResponse(id,{...get,part:7},data))
  assert.throws(()=>watchResponse(id,{...get,at:AUDIO_BYTES},data))
  assert.throws(()=>watchResponse(id,get,data.slice(0,-1)))
  assert.throws(()=>phoneRequest(data))
  assert.throws(()=>phoneRequest(audioRequest(id,{...get,at:1})))
  assert.equal(watchResponse(id,get,phoneResponse(msg,{error:'Watch too slow'})).error,'Watch too slow')
})
