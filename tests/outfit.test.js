import {test} from 'node:test'
import assert from 'node:assert/strict'
import {watchPortrait} from '../lib/outfit.js'

test('the cached portrait survives interrupted and malformed updates, and changes only on complete delivery', () => {
  const files = new Map(), screens=[], calls=[]
  let idle=false, clock=0, incoming, tick, receive, change
  const io={
    idle:()=>idle, now:()=>clock,
    size:path=>files.get(path),
    read:path=>files.get(path),
    write:(path,meta)=>files.set(path,meta),
    display:src=>{screens.push(src);return true},
    request:async msg=>calls.push(msg),
    every:fn=>{tick=fn;return 4},
    cancel:id=>assert.equal(id,4),
    listen:fn=>{receive=fn}, unlisten:()=>{},
    next:()=>{const file=incoming; incoming=null; return file}
  }
  function deliver(slot,revision,size=999) {
    files.set('download/muse-'+slot+'.png',size)
    incoming={params:{type:'muse',slot,revision,size:999},filePath:'data://download/muse-'+slot+'.png',
      on:(event,fn)=>{change=state=>fn({data:{readyState:state}})}}
    receive()
  }
  const close=watchPortrait(io)
  tick()
  assert.equal(calls.length,0)
  idle=true
  tick()
  tick()
  assert.deepEqual(calls,[{op:'avatar',slot:0,revision:''}])
  const a='a'.repeat(64),b='b'.repeat(64)
  deliver(0,a)
  assert.equal(screens.length,0)
  change('transferred')
  assert.equal(screens.length,1)
  clock+=900000
  tick()
  assert.deepEqual(calls[1],{op:'avatar',slot:1,revision:a})
  deliver(1,b)
  change('error')
  deliver(1,b,500)
  change('transferred')
  deliver(1,'invalid')
  change('transferred')
  assert.equal(screens.length,1)
  deliver(1,b)
  close()
  change('transferred')
  assert.equal(screens.length,1)
  const end=watchPortrait(io)
  assert.deepEqual(screens,['data://download/muse-0.png','data://download/muse-0.png'])
  deliver(1,b)
  change('transferred')
  assert.equal(screens[2],'data://download/muse-1.png')
  end()
})
