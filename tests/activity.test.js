import {test} from 'node:test'
import assert from 'node:assert/strict'
import {questionRange} from '../lib/activity.js'
import {startVoice} from '../lib/voice.js'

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
