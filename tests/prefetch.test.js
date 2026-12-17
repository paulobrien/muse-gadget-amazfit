import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createContext,SourceTextModule,SyntheticModule} from 'node:vm'
import {phoneRequest,phoneResponse} from '../lib/audio-wire.js'
import {startVoice,VOICE_FILE} from '../lib/voice.js'

// Run the real phone and watch transfer code on the same simulated clock.
// Use the binary adapter when both ends support it and exercise the legacy path too.
async function simulate({binary=true,durations=[2100,2400,2150,950],latency=700,packet=550,cancel=false,waiting=false}={}) {
  let packets=0, payload=0
  let now=0, serial=0, complete=false, stop, error, cancelled=false
  const pending=new Map(), files=new Map(), starts=[], saved=[], fetched=[], playback=[]
  function schedule(fn,ms) {
    const id=++serial
    pending.set(id,{fn,at:now+ms})
    return id
  }
  const clear=id=>pending.delete(id)
  const delay=ms=>new Promise(resolve=>schedule(resolve,ms))
  const context=createContext({
    settings:{settingsStorage:{getItem:()=> 'test'}},
    setTimeout:schedule,clearTimeout:clear,Date:{now:()=>now},
    fetch:async ({url,body})=>{
      if (url.endsWith('/status')) return {body:{ready:true}}
      if (url.endsWith('/turn')) return {body:{id:'fixture'}}
      const {part,cancel:abort}=JSON.parse(body)
      if (abort) { cancelled=true; return {body:{cancelled:true}} }
      fetched.push(part)
      starts.push(now)
      await delay(latency)
      if (part===1 && waiting) { waiting=false;return {body:{waiting:true}} }
      const ms=durations[part]
      const audio=Buffer.alloc(Math.round(ms*2.65),part+1).toString('base64')
      return {body:{ms,part,audio,growing:true,more:part+1<durations.length}}
    }
  })
  const mod=new SourceTextModule(readFileSync(new URL('../app-side/relay.js',import.meta.url),'utf8'),{context})
  await mod.link(async spec=>{
    const name=spec.includes('endpoint')?'endpoint':'MAX_QUESTION'
    return new SyntheticModule([name],function(){this.setExport(name,name==='endpoint'?'https://test.invalid':10000)},{context})
  })
  await mod.evaluate()
  function save(path,buf) {
    saved.push(now)
    files.set(path,buf.byteLength)
    if (cancel) schedule(()=>stop(),1)
  }
  const io={
    now:()=>now,every:schedule,cancel:clear,read:()=>new Uint8Array(12),
    size:path=>files.get(path),writePart:save,writeVoice:buf=>save(VOICE_FILE,buf),
    appendVoice(buf,at) {
      assert.equal(files.get(VOICE_FILE),at)
      saved.push(now)
      files.set(VOICE_FILE,at+buf.byteLength)
    },
    request:async msg=>{
      const wire=msg instanceof ArrayBuffer
      if (wire) msg=phoneRequest(msg)
      if (!binary && msg.op==='start') delete msg.binary
      const result=await mod.namespace.relay(msg)
      const response=wire ? phoneResponse(msg,result) : result
      if (msg.op==='get' && result.chunk) {
        packets++
        payload+=wire ? response.byteLength : JSON.stringify(result).length
        await delay(packet)
      }
      return response
    }
  }
  const ready=clip=>playback.push({time:now,ms:clip.ms})
  stop=startVoice(io,12,()=>{},(message,clip)=>{
    complete=true
    error=message
    if (clip) ready(clip)
  })
  for(let i=0;i<2000;i++) {
    await new Promise(resolve=>setImmediate(resolve))
    if (!pending.size) break
    const [id,event]=Array.from(pending).sort((a,b)=>a[1].at-b[1].at)[0]
    pending.delete(id)
    now=event.at
    event.fn()
  }
  assert.equal(pending.size,0)
  assert.equal(complete,!cancel)
  assert.ok(!error,error)
  if (!cancel) {
    assert.equal(playback.length,1)
    assert.equal(playback[0].time,saved.at(-1))
    assert.equal(playback[0].ms,durations.reduce((a,b)=>a+b,0))
    assert.equal(files.get(VOICE_FILE),durations.reduce((a,b)=>a+Math.round(b*2.65),0))
  }
  return {packets,payload,starts,saved,fetched,playback,cancelled}
}

test('phone still prefetches the next batch while the watch waits for the complete file',async()=>{
  const result=await simulate()
  assert.deepEqual(result.fetched,[0,1,2,3])
  assert.ok(result.starts[1]<result.saved[0])
  assert.equal(result.saved.length,4)
})

test('short replies play immediately after saving and a slow transfer cannot trigger early playback',async()=>{
  const single=await simulate({durations:[1200]})
  assert.equal(single.playback[0].time,single.saved[0])
  const slow=await simulate({latency:3200,durations:[2100,1900]})
  assert.ok(slow.playback[0].time-slow.saved[0]>650)
})

test('a waiting prefetch retries the same part and cancellation discards the queued first clip',async()=>{
  const retry=await simulate({waiting:true})
  assert.deepEqual(retry.fetched,[0,1,1,2,3])
  const cancelled=await simulate({cancel:true,latency:3200})
  assert.ok(cancelled.cancelled)
  assert.equal(cancelled.saved.length,1)
  assert.equal(cancelled.playback.length,0)
})

test('a slow watch can receive more than 260 seconds of continuous ordered audio',async()=>{
  const durations=[...Array(80).fill(3800),1200]
  const run=await simulate({durations,packet:1150})
  assert.equal(run.playback[0].ms,305200)
  assert.equal(run.fetched.length,durations.length)
  assert.ok(run.saved.at(-1)>260000)
})

test('binary and legacy transfer the same simulated answer with fewer round trips in binary mode',async()=>{
  const options={durations:[...Array(12).fill(1600),800],packet:300,latency:220}
  const modern=await simulate(options)
  const legacy=await simulate({...options,binary:false})
  assert.equal(modern.playback[0].ms,20000)
  assert.deepEqual(modern.fetched,legacy.fetched)
  assert.equal(modern.packets,25)
  assert.equal(legacy.packets,38)
  assert.ok(modern.payload<legacy.payload*0.8)
  assert.ok(modern.playback[0].time<legacy.playback[0].time)
})
