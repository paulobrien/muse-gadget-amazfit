import {test} from 'node:test'
import assert from 'node:assert/strict'
import {questionRange} from '../lib/activity.js'
import {startVoice} from '../lib/voice.js'
import {phoneRequest,phoneResponse,questionReader,restoreQuestion,restoreLengths} from '../lib/audio-wire.js'

test('lean questions omit final ranges, keep full recording bitrate and interoperate with older phones',async()=>{
  for(const [length,lean] of [[110,true],[800,true],[110,false]]) {
    const data=clip(length), before=data.slice(), sent=[]
    const io={now:()=>0,read:()=>data.buffer,readChunk:(p,n)=>{
      assert.ok(n<=4096)
      return data.slice(p,p+n)
    },request:async m=>{
      if(m.op==='start') {
        assert.equal(m.size,length*104)
        assert.equal(m.lean,1)
        assert.equal(m.recordKbps,Math.round((length-8)*800/60)/100)
        return {ready:true,binary:1,window:2,compact:1,...(lean ? {lean:1} : {})}
      }
      if(m.op==='cancel')return {}
      const msg=phoneRequest(m)
      if(msg.op==='get')return phoneResponse(msg,{error:'fixture end'})
      sent.push(Buffer.from(msg.chunk,'base64'))
      const next=msg.at+msg.chunk.length
      return phoneResponse(msg,next===4*Math.ceil(msg.packedSize/3) ? {waiting:true} : {next})
    }}
    const outcome=await new Promise(resolve=>startVoice(io,data.length,()=>{},resolve))
    assert.equal(outcome,'fixture end')
    const packed=Buffer.concat(sent)
    const expected=data.slice(length*19,length*123)
    if(lean) {
      assert.equal(packed.length,104*(length-(length===110 ? 7 : 5)))
      for(let i=0;i<expected.length;i+=length)expected.fill(0,i+4,i+8)
      assert.deepEqual(restoreQuestion(packed,expected.length),expected)
    } else assert.deepEqual(restoreLengths(packed),expected)
    assert.deepEqual(data,before)
  }
})

test('payload bitrate uses all packets before trimming and handles long files in bounded reads',()=>{
  const frames=Array.from({length:470},(_,i)=>{
    const n=[2,255,256,1275][i%4]
    const frame=Buffer.alloc(8+n,i%256)
    frame.writeUInt32BE(n)
    frame[8]=72
    frame[9]=128
    return frame
  })
  const raw=Buffer.concat(frames)
  const info={}
  const io={readChunk:(p,n)=>{assert.ok(n<=4096);return raw.subarray(p,p+n)}}
  const range=questionRange(io,raw.length,null,info)
  assert.deepEqual(range,{start:0,size:raw.length})
  assert.equal(info.recordKbps,Math.round((raw.length-8*frames.length)*800/(20*frames.length))/100)
  const expected=Buffer.concat(frames.map(f=>{const r=Buffer.from(f);r.fill(0,4,8);return r}))
  for(const step of [17,3456]){
    const read=questionReader(io,null,0,raw.length,info.packedSize)
    const sent=[]
    for(let i=0;i<info.packedSize;i+=step)sent.push(read(i,Math.min(step,info.packedSize-i)))
    const packed=Buffer.concat(sent)
    assert.deepEqual(Buffer.from(restoreQuestion(packed,raw.length)),expected)
    assert.throws(()=>restoreQuestion(packed.subarray(0,-1),raw.length))
    assert.throws(()=>restoreQuestion(packed,raw.length+1))
  }
  for(const bad of [[0],[0,0,2,88,0],[0,5,0],[1,0]])assert.throws(()=>restoreQuestion(Uint8Array.from(bad),10))
  const malformed={}
  questionRange(io,raw.length-1,null,malformed)
  assert.deepEqual(malformed,{})
})

function clip(length=110) {
  const data=new Uint8Array(length*150)
  for(let i=0;i<150;i++) {
    const flags=(i>=25 && i<45) || (i>=70 && i<115) ? 224 : 0
    data.set([0,0,(length-8)>>8,(length-8)&255,0,0,0,i,88,flags],i*length)
  }
  return data
}
test('Opus 88 trim preserves 360ms of lead, 480ms of tail and the complete internal pause',()=>{
  for(const length of [110,800]) {
    const data=clip(length)
    const io={readChunk:(pos,n)=>data.slice(pos,pos+n)}
    const range=questionRange(io,data.length,length===110 ? data : null)
    assert.deepEqual(range,{start:length*19,size:length*104})
  }
})
test('uncertain, short, silent, malformed and unsupported questions stay intact',()=>{
  for(const mode of ['brief','silent','stereo','celt','size','edges','broken']) {
    let data=clip()
    if (mode==='broken') data=data.slice(0,-2)
    if (mode==='size') data[0]=1
    if (mode==='stereo') data[8]|=4
    if (mode==='celt') data[8]=128
    for(let i=0;i<150;i++){
      if(mode==='brief') data[i*110+9]=i===60 ? 224 : 0
      if(mode==='silent') data[i*110+9]=0
      if(mode==='edges') data[i*110+9]=i>=3 && i<145 ? 224 : 0
    }
    assert.deepEqual(questionRange({},data.length,data),{start:0,size:data.length},mode)
  }
})
test('both upload sizes announce trimmed lengths and transmit only the chosen range without editing local audio',async()=>{
  for(const length of [110,800]){
    const data=clip(length), original=data.slice(), sent=[]
    const io={now:()=>100,read:()=>data.buffer,readChunk:(p,n)=>data.slice(p,p+n),
      request:async m=>{
        if(m.op==='start'){assert.equal(m.size,length*104);return {ready:true}}
        if(m.op==='put'){
          sent.push(Buffer.from(m.chunk,'base64'))
          return m.at+m.chunk.length===4*Math.ceil(length*104/3) ? {waiting:true} : {next:m.at+m.chunk.length}
        }
        return {error:'fixture end'}
      }}
    const outcome=await new Promise(resolve=>startVoice(io,data.length,()=>{},resolve))
    assert.equal(outcome,'fixture end')
    assert.deepEqual(Buffer.concat(sent),Buffer.from(data.slice(19*length,123*length)))
    assert.deepEqual(data,original)
  }
})
