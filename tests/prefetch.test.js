import * as wireLib from '../lib/audio-wire.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createContext,SourceTextModule,SyntheticModule} from 'node:vm'
import {phoneRequest,phoneResponse} from '../lib/audio-wire.js'
import {startVoice,VOICE_FILE,checksum,partFile} from '../lib/voice.js'

// Run the real phone and watch transfer code on the same simulated clock.
// Use the binary adapter when both ends support it and exercise the legacy path too.
async function simulate({activeVoice=false,profile=null,response=false,finished=false,statusDelay=0,early=false,binary=true,framed=false,preflightAge=null,durations=[2100,2400,2150,950],latency=700,packet=550,cancel=false,waiting=false}={}) {
  const downloaded=[],opened=[],reports=[]
  let reportId, rx
  let hint
  let statusChecks=0, turns=0, packedUp=false, packedDown=false
  function audio(ms,seed) {
    if (!framed) return Buffer.alloc(Math.round(ms*2.65),seed)
    return Buffer.concat(Array.from({length:ms/20},(_,i)=>{
      const size=profile ? 25 : 44+(i%3)
      const frame=Buffer.alloc(8+size,(seed+i)%256)
      frame.writeUInt32BE(size)
      return frame
    }))
  }
  const question=framed ? audio(3000,54) : Buffer.alloc(12)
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
      if (url.endsWith('/status')) {
        if (JSON.parse(body).upload!=null) hint=JSON.parse(body).upload
        statusChecks++; if(statusDelay && statusChecks===1) await delay(statusDelay); return {body:{ready:true}} }
      if (url.endsWith('/turn')) {
        if (activeVoice) {
          assert.equal(JSON.parse(body).quickHead,true)
          assert.equal(JSON.parse(body).smooth,true)
          assert.equal(JSON.parse(body).joinHead,true)
          assert.equal(typeof hint,'number')
          assert.equal(JSON.parse(body).upload,hint)
        } else assert.equal(JSON.parse(body).upload,undefined)
        assert.deepEqual(Buffer.from(JSON.parse(body).audio,'base64'),question)
        assert.equal(!!JSON.parse(body).early,early)
        if(response) assert.equal(JSON.parse(body).multi,true)
        if(early && binary) assert.equal(JSON.parse(body).flow,1)
        if(profile) profile.origin=now
        turns++
        return {body:{id:'fixture'}}
      }
      if (url.endsWith('/timing')) {reports.push(JSON.parse(body)); return {body:{ok:true}}}
      const {part,cancel:abort}=JSON.parse(body)
      if (abort) { cancelled=true; return {body:{cancelled:true}} }
      fetched.push(part)
      starts.push(now)
      await delay(profile ? Math.max(0,profile.origin+profile.times[part]-now) : latency)
      if (part===1 && waiting) { waiting=false;return {body:{waiting:true}} }
      const ms=durations[part]
      let seal
      if (profile) {
        const more=part<durations.length-1
        if (part===durations.length-2 || !more) {
          const all=Buffer.concat(durations.map((ms,i)=>audio(ms,i+1)).slice(more?0:part,part+1))
          seal={bytes:all.length,crc:checksum(0,all),response:more}
        }
        return {body:{ms,part,more,seal,growing:true,audio:audio(ms,part+1).toString('base64')}}
      }
      if (response) {
        if (part===durations.length && finished) return {body:{finished:true,part,growing:true,relayMs:8000}}
        const raw=audio(ms,part+1)
        const more=finished || part+1<durations.length
        return {body:{ms,part,more,growing:true,audio:raw.toString('base64'),
          seal:{bytes:raw.length,crc:checksum(0,raw),response:more}}}
      }
      if (early && (part===2 || part===durations.length-1)) {
        const all=Buffer.concat(durations.map((ms,i)=>audio(ms,i+1)).slice(part===2?0:3,part+1))
        seal={bytes:all.length,crc:checksum(0,all)}
      }
      return {body:{ms,part,seal,audio:audio(ms,part+1).toString('base64'),growing:true,more:part+1<durations.length}}
    }
  })
  const mod=new SourceTextModule(readFileSync(new URL('../app-side/relay.js',import.meta.url),'utf8'),{context})
  await mod.link(async spec=>{
    if (spec.includes('audio-wire')) return new SyntheticModule(Object.keys(wireLib),function(){
      for (const k in wireLib) this.setExport(k,wireLib[k])
    },{context})
    if (spec.includes('endpoint-config')) return new SyntheticModule(['destination','remember','phoneStorage'],function(){
      this.setExport('destination',()=>({url:'https://test.invalid',key:'voice-v1'}))
      this.setExport('phoneStorage',()=>context.settings.settingsStorage)
      this.setExport('remember',(storage,route,key)=>storage.setItem(route.key,key))
    },{context})
    return new SyntheticModule(['MAX_QUESTION'],function(){this.setExport('MAX_QUESTION',10000)},{context})
  })
  await mod.evaluate()
  if (preflightAge!==null) {
    await mod.namespace.relay({op:'preflight'})
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(turns,0)
    now+=preflightAge
  }
  function save(path,buf) {
    downloaded.push(Buffer.from(buf))
    saved.push(now)
    files.set(path,buf.byteLength)
    if (cancel) schedule(()=>stop(),1)
  }
  const io={
    activeVoice,now:()=>now,every:schedule,cancel:clear,read:()=>question,
    size:path=>files.get(path),writePart:save,writeVoice:buf=>save(VOICE_FILE,buf),
    appendVoice(buf,at,path=VOICE_FILE) {
      assert.equal(files.get(path),at)
      if(opened.length) assert.equal(path,partFile(0))
      downloaded.push(Buffer.from(buf))
      saved.push(now)
      files.set(path,at+buf.byteLength)
    },
    request:async msg=>{
      const wire=msg instanceof ArrayBuffer
      if (wire) msg=phoneRequest(msg)
      if (!binary && msg.op==='start') delete msg.binary
      if (msg.packedSize) packedUp=true
      const result=await mod.namespace.relay(msg)
      if (result.packed) packedDown=true
      const response=wire ? phoneResponse(msg,result) : result
      if (msg.op==='get' && result.chunk) {
        packets++
        payload+=wire ? response.byteLength : JSON.stringify(result).length
        await delay(profile ? profile.overhead+Math.min(wireLib.AUDIO_BYTES,result.rawSize-msg.at/4*3)/profile.rate : packet)
      }
      return response
    }
  }
  const ready=clip=>playback.push({time:now,ms:clip.ms})
  stop=startVoice(io,question.length,()=>{},(message,clip)=>{
    complete=true
    error=message
    if (clip) {ready(clip); reportId=clip.turn; rx=clip.rx}
  },early ? clip=>opened.push({...clip,at:now}) : null)
  for(let i=0;i<2000;i++) {
    await new Promise(resolve=>setImmediate(resolve))
    if (!pending.size) break
    const [id,event]=Array.from(pending).sort((a,b)=>a[1].at-b[1].at)[0]
    pending.delete(id)
    now=event.at
    event.fn()
  }
  assert.equal(pending.size,0)
  assert.equal(turns,1)
  assert.equal(complete,!cancel)
  assert.ok(!error,error)
  if (!cancel) {
    assert.deepEqual(Buffer.concat(downloaded),Buffer.concat(durations.map((ms,i)=>audio(ms,i+1))))
    assert.equal(playback.length,1)
    if(!finished) assert.equal(playback[0].time,saved.at(-1))
    assert.equal(playback[0].ms,durations.reduce((a,b)=>a+b,0))
    if (profile) {
      assert.equal(files.get(VOICE_FILE),durations.slice(0,-1).reduce((a,b)=>a+audio(b,1).length,0))
      assert.equal(files.get(partFile(0)),audio(durations.at(-1),1).length)
    } else if (response) {
      durations.forEach((ms,i)=>assert.equal(files.get(i?partFile(i-1):VOICE_FILE),audio(ms,i+1).length))
    } else if (early) {
      assert.equal(files.get(VOICE_FILE),durations.slice(0,3).reduce((a,b)=>a+audio(b,1).length,0))
      assert.equal(files.get(partFile(0)),durations.slice(3).reduce((a,b)=>a+audio(b,1).length,0))
    } else assert.equal(files.get(VOICE_FILE),durations.reduce((a,b)=>a+audio(b,1).length,0))
  }
  if (activeVoice && !cancel) {
    assert.ok(rx.batches)
    const msg={op:'timing',id:reportId,totalMs:now,rx:{...rx,private:'secret'}}
    const extra={op:'timing',id:reportId,playback:{files:2,joined:0,switches:1,partial:0,
      edges:[[1920,2400,1100,100,0]],data:'secret'}}
    for (const request of [{...extra,id:reportId+1},msg,msg,extra,extra]) await mod.namespace.relay(request)
    assert.equal(reports.length,2)
    assert.equal(reports[0].id,'fixture')
    assert.equal(reports[0].rx.batches,rx.batches)
    assert.deepEqual(reports[1].playback.edges,extra.playback.edges)
    assert.ok(!JSON.stringify(reports).includes('secret'))
  }
  return {rx,opened,packedUp,packedDown,statusChecks,packets,payload,starts,saved,fetched,playback,cancelled}
}

test('phone still prefetches the next batch while the watch waits for the complete file',async()=>{
  const result=await simulate()
  assert.deepEqual(result.fetched,[0,1,2,3])
  assert.ok(result.starts[1]<result.saved[0])
  assert.ok(result.saved.length<=4)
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
  assert.ok(modern.packets<25)
  assert.equal(legacy.packets,38)
  assert.ok(modern.payload<legacy.payload*0.8)
  assert.ok(modern.playback[0].time<legacy.playback[0].time)
})

test('packing preserves every byte in both directions and a stale connection check expires',async()=>{
  const options={framed:true,durations:[1600,1600,1600,1600,320],latency:100,packet:400}
  const warm=await simulate({...options,preflightAge:4500})
  assert.equal(warm.packedUp,true)
  assert.equal(warm.packedDown,true)
  assert.equal(warm.statusChecks,1)
  assert.deepEqual(warm.fetched,[0,1,2,3,4])
  assert.ok(warm.saved.length<5)
  const crossed=await simulate({...options,preflightAge:20,statusDelay:200})
  assert.equal(crossed.statusChecks,1)
  const stuck=await simulate({...options,preflightAge:20,statusDelay:800})
  assert.equal(stuck.statusChecks,2)
  const stale=await simulate({...options,preflightAge:36000})
  assert.equal(stale.statusChecks,2)
  const legacy=await simulate({...options,binary:false})
  assert.equal(legacy.packedUp,false)
  assert.equal(legacy.packedDown,false)
})

test('a long empty poll is retried once without skipping the next result',async()=>{
  const run=await simulate({latency:3500,waiting:true})
  assert.deepEqual(run.fetched,[0,1,1,2,3])
})

test('Fast mode verifies the closed first file, keeps a reserve and downloads into a second file',async()=>{
  assert.equal(checksum(0,Buffer.from('123456789')),0xcbf43926)
  const config={early:true,framed:true,durations:[1600,1600,1600,1600,1600,1600,1600,800],latency:1300,packet:300}
  const run=await simulate(config)
  assert.equal(run.opened.length,1)
  assert.equal(run.opened[0].path,VOICE_FILE)
  assert.equal(run.opened[0].ms,4800)
  assert.ok(run.opened[0].at<run.playback[0].time)
  console.log('Simulated 12s reply. First file ready',run.opened[0].at,'ms. Both ready',run.playback[0].time,'ms.')
  const burst=await simulate({...config,latency:30,packet:800})
  assert.equal(burst.playback[0].ms,12000)
})

test('phone preserves search boundaries and can finish without generating a phantom reply',async()=>{
  for (const finished of [false,true]) {
    const durations=finished?[800]:[800,600,2200]
    const run=await simulate({early:true,response:true,finished,framed:true,durations,latency:1100,packet:100})
    assert.deepEqual(run.opened.map(o=>o.ms),finished?[800]:[800,600])
    assert.ok(run.opened[0].at<run.playback[0].time)
    assert.equal(run.opened[0].at,run.saved[0])
  }
})

test('compare opening batches over the simulated watch and phone link',async()=>{
  // Generated 10 kbps packets, 40 ms delivery steps, fixed link overhead.
  // Measure the verified player handoff separately from the first write.
  async function run(head,rate,batch,overhead=65,sealDelay=350) {
    const times=[],durations=[]
    const hold=batch===1600 ? 400 : 20
    let sent=0
    while(sent+batch<=3200 && sent+batch+hold<=head) {
      sent+=batch
      times.push(Math.min(head,Math.ceil((sent+hold)/40)*40))
      durations.push(batch)
    }
    times.push(head+sealDelay,head+4000)
    durations.push(head-sent,1200)
    const r=await simulate({profile:{times,rate,overhead},framed:true,early:true,durations})
    assert.equal(r.opened.length,1)
    assert.equal(r.opened[0].ms,head)
    assert.equal(r.opened[0].at,r.saved.at(-2))
    return [r.saved[0],r.opened[0].at,r.packets]
  }
  const examples=[[3400,3.91],[3000,4.15],[3120,5.12]]
  for(const batch of [400,640,800,1600]) {
    const results=[]
    for(const [head,rate] of examples) {
      const baseline=await run(head,rate,1600)
      const trial=await run(head,rate,batch)
      results.push(trial.map((n,i)=>Math.round(baseline[i]-n)))
    }
    const mean=i=>Math.round(results.reduce((sum,row)=>sum+row[i],0)/results.length)
    console.log('Batch',batch,'mean first write gain',mean(0),'ms, playback gain',mean(1),'ms, extra reads',-mean(2),results)
    if (batch===800) assert.ok(results.every(row=>row[1]>0 && row[2]>=-3))
  }
  for(const head of [600,800,840,1200,2000,2400,3120,3200,3600]) {
    for(const sealDelay of [0,350]) {
      const old=await run(head,2,1600,160,sealDelay)
      const fast=await run(head,2,800,160,sealDelay)
      assert.ok(fast[1]<=old[1]+165,'at most one extra transaction of delay')
    }
  }
})

test('early quiet file waits for a reserve even on fast links',async()=>{
  const options={early:true,framed:true,durations:[800,800,640,800,800,800,160],latency:800,packet:120}
  const run=await simulate(options)
  assert.equal(run.opened[0].ms,2240)
  assert.ok(run.opened[0].at>=run.saved[4])
  assert.ok(run.opened[0].at<run.playback[0].time)
  const longer=await simulate({...options,durations:[800,800,980,800,800,800,160]})
  assert.equal(longer.opened[0].at,longer.saved[3])
})

test('Active overlaps a prepared upload and adapts the first verified quiet join to delivery pace',async()=>{
  const options={preflightAge:2500,early:true,framed:true,durations:[800,800,320,800,800,800,160],latency:800,packet:120}
  const baseline=await simulate(options)
  const fast=await simulate({...options,activeVoice:true})
  assert.equal(fast.opened[0].ms,1920)
  assert.equal(fast.rx.maxTransferMs,120)
  assert.ok(fast.rx.maxPhoneWaitMs>0)
  assert.ok(fast.rx.secondVerifiedMs>fast.rx.firstVerifiedMs)
  assert.equal(fast.opened[0].at,fast.saved[3])
  assert.equal(baseline.opened[0].at,baseline.saved[4])
  assert.ok(fast.opened[0].at<baseline.opened[0].at)
  for (const change of [{latency:1250},{packet:720}]) {
    const slow=await simulate({...options,activeVoice:true,...change})
    assert.ok(slow.opened[0].at>=slow.saved[4])
  }
})
