import {test} from 'node:test'
import assert from 'node:assert/strict'
import {startVoice} from '../lib/voice.js'
import {AUDIO_BYTES,phoneRequest,phoneResponse} from '../lib/audio-wire.js'

// One shared radio, ordered writes, independent acknowledgement latency.
// Resolve late ACKs out of order and keep the final write behind all ACKs.
async function run({window=2,reverse=false,fail=false,cancel=false,ack=70}={}) {
  const audio=Buffer.alloc(6*AUDIO_BYTES+400,42)
  let now=0,busy=0,inFlight=0,peak=0,offset=0,submitted=0,finished=0,aborted=0
  const events=[],progress=[],delivered=[]
  const io={
    now:()=>now, read:()=>audio,
    request:async data=>{
      if (data.op==='start') {
        assert.equal(data.window,2)
        return {ready:true,binary:1,window}
      }
      if (data.op==='cancel') {aborted++;return {}}
      const msg=phoneRequest(data)
      if (msg.op==='get') return phoneResponse(msg,{error:'End of simulation'})
      assert.equal(msg.at,offset)
      offset+=msg.chunk.length
      if (offset===4*Math.ceil(audio.length/3)) {
        assert.equal(inFlight,0)
        submitted++
      }
      peak=Math.max(peak,++inFlight)
      busy=Math.max(busy,now)+180
      await new Promise(resolve=>events.push({at:busy+(reverse && !msg.at ? 360 : ack),resolve}))
      inFlight--
      delivered.push(msg.at)
      if(fail && !msg.at) throw Error('ACK timeout')
      return phoneResponse(msg,msg.at+msg.chunk.length===4*Math.ceil(audio.length/3)
        ? {waiting:true} : {next:msg.at+msg.chunk.length})
    }
  }
  const stop=startVoice(io,audio.length,(status,n)=>{
    if(status==='Sending')progress.push(n)
  },()=>{finished++})
  for(let i=0;i<20;i++) {
    await new Promise(resolve=>setImmediate(resolve))
    if(!events.length) break
    if(cancel && !i)stop()
    const e=events.sort((a,b)=>a.at-b.at).shift()
    now=e.at
    e.resolve()
  }
  assert.equal(inFlight,0)
  assert.equal(submitted,fail||cancel ? 0 : 1)
  assert.equal(finished,cancel ? 0 : 1)
  assert.equal(aborted,1) // includes the simulated end-of-transfer error
  assert.deepEqual(progress,[...progress].sort((a,b)=>a-b))
  if(reverse)assert.equal(delivered[1],0)
  return {now,peak}
}

test('two upload slots overlap ACKs without increasing radio capacity',async()=>{
  const old=await run({window:1})
  const modern=await run()
  assert.equal(old.peak,1)
  assert.equal(modern.peak,2)
  assert.equal(old.now,1750)
  assert.equal(modern.now,1400)
  assert.equal((await run({ack:0})).now,(await run({window:1,ack:0})).now)
  await run({reverse:true})
})

test('a missing acknowledgement or cancellation prevents the final upload',async()=>{
  await run({reverse:true,fail:true})
  await run({cancel:true})
})
