import * as wireLib from '../lib/audio-wire.js'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createContext,SourceTextModule,SyntheticModule} from 'node:vm'
import {readFileSync} from 'node:fs'

const source=readFileSync(new URL('../app-side/relay.js',import.meta.url),'utf8')
async function exercise({convert,queueError=false,status=200,timeout=false}={}) {
  const sent=[], downloads=[]
  const context=createContext({
    settings:{settingsStorage:{getItem:()=> 'fake'}},
    fetch:async()=>({body:{revision:'b'.repeat(64)}}),
    network:{downloader:{downloadFile(args) {
      const task={}
      downloads.push(args.filePath)
      setImmediate(()=>task.onSuccess({statusCode:status,filePath:args.filePath}))
      return task
    }}},
    image:convert ? {convert} : undefined,
    transferFile:{getOutbox(){
      if (queueError) throw Error('private failure')
      return {enqueueFile(path,options){
        sent.push({path,options})
        return {readyState:'transferred',on(){}}
      }}
    }},
    setTimeout:(fn,ms)=>setTimeout(fn,timeout && ms===45000 ? 1 : ms),clearTimeout
  })
  const mod=new SourceTextModule(source,{context})
  await mod.link(async spec=>{
    if (spec.includes('audio-wire')) return new SyntheticModule(Object.keys(wireLib),function(){
      for (const k in wireLib) this.setExport(k,wireLib[k])
    },{context})
    const key=spec.includes('endpoint')?'endpoint':'MAX_QUESTION'
    return new SyntheticModule([key],function(){this.setExport(key,key==='endpoint'?'https://example.invalid':1000)},{context})
  })
  await mod.evaluate()
  const relay=mod.namespace.relay
  await relay({op:'avatar',slot:1,revision:''})
  for(let i=0;i<100;i++) {
    await new Promise(resolve=>setTimeout(resolve,2))
    const response=await relay({op:'avatarStatus'})
    assert.ok(!JSON.stringify(response).includes('private'))
    if (!['checking','download','convert','metadata','outbox','transfer'].includes(response.stage))
      return {stage:response.stage,sent,downloads}
  }
  assert.fail('Avatar job did not settle')
}

test('retry a rejected separate conversion once using a fresh in-place download',async()=>{
  const attempts=[]
  const {sent,downloads,stage}=await exercise({convert:async args=>{
    attempts.push(args)
    if (args.filePath!==args.targetFilePath) throw Error('private failure')
    return {...args,options:{size:123}}
  }})
  assert.equal(stage,'sent')
  assert.deepEqual(downloads,['data://download/source-176-1.png','data://download/muse-176-1.png'])
  assert.equal(attempts.length,2)
  assert.equal(sent.length,1)
  assert.equal(sent[0].path,'data://download/muse-176-1.png')
  assert.equal(sent[0].options.size,123)
})

test('distinguish image, queue, size and HTTP failures without exposing native errors',async()=>{
  for(const [expected,scenario] of [
    ['noConverter',{}],
    ['downloadError',{status:403}],
    ['convertError',{convert:async()=>{throw Error('private failure')}}],
    ['outboxError',{queueError:true,convert:async()=>({size:111})}],
    ['size',{convert:async()=>({options:{size:1660000}})}],
    ['badPath',{convert:async()=>({targetFilePath:'data://download/muse-0.png'})}],
    ['convertTimeout',{timeout:true,convert:()=>new Promise(()=>{})}]
  ]) {
    const {stage,sent,downloads}=await exercise(scenario)
    assert.equal(stage,expected)
    assert.equal(sent.length,0)
    assert.equal(downloads.length,expected==='convertError'?2:1)
  }
})
