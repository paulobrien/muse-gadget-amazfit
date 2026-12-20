import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { originOf, scoped, SELECTED, DRAFT, PIN, CHECK, RESULT, keyName, requestCheck, saveOrigin } from '../lib/relay-settings.js'
import { destination, listen, remember, testPending } from '../app-side/endpoint-config.js'
import { showSettings } from '../setting/view.js'

function phone() {
  const store=new EventEmitter(), map=new Map()
  store.getItem=k=>map.get(k)
  store.setItem=(key,value)=>{map.set(key,value);store.emit('change',{key})}
  return store
}
const host='https://demo.example.workers.dev'
const tick=()=>new Promise(r=>setImmediate(r))

test('accept only a bare HTTPS Worker origin',()=>{
  assert.equal(originOf(' '+host.toUpperCase()+'/ '),host)
  for(const url of [null,host+'/a',host+'#x',host+'?key=a',host+':80',host+'.example',
    'https://bad@demo.example.workers.dev','https://-d.d.workers.dev','https://d-.d.workers.dev',
    'http://demo.example.workers.dev','https://a.b.c.workers.dev','https://a.b.workers.dev\\x']){
    assert.equal(originOf(url),'')
  }
})

test('Zepp settings checks without credentials, requires Save and isolates Active, Lab and Bip',async t=>{
  const store=phone()
  const active=scoped(store,'active'), bip=scoped(store,'bip')
  const first=host.replace('demo','active')
  active.setItem(SELECTED,first)
  active.setItem(keyName(first),'a'.repeat(64))
  store.setItem('voice-v1','b'.repeat(64))
  store.setItem('voice-bip-v1','c'.repeat(64))
  const calls=[]
  let page
  for(const [k,f] of Object.entries({
    AppSettingsPage:p=>{page=p},Text:(props,text)=>({text}),View:(props,items)=>items,
    TextInput:item=>item,Button:item=>item,fetch:async req=>{calls.push(req);return {body:'{"version":"0.4.1"}'}}
  })){
    const original=globalThis[k]
    globalThis[k]=f
    t.after(()=>{if(original)globalThis[k]=original;else delete globalThis[k]})
  }
  const stop=listen(store,'bip')
  t.after(stop)
  showSettings('bip')
  const ui=()=>page.build({settingsStorage:store})
  const field=name=>ui().find(i=>i.label===name)
  assert.equal(destination(bip),null)
  field('Relay URL').onChange('not-a-token')
  assert.ok(!bip.getItem(DRAFT).includes('not-a-token'))
  field('Relay URL').onChange(host)
  assert.equal(field('Use this relay'),undefined)
  field('Test connection').onClick()
  await tick()
  assert.deepEqual(calls,[{url:host+'/health',method:'GET'}])
  assert.equal(destination(bip),null)
  field('Use this relay').onClick()
  assert.deepEqual(destination(bip),{url:host,key:keyName(host)})
  assert.equal(bip.getItem(keyName(host)),undefined)
  remember(bip,destination(bip),'d'.repeat(64))
  assert.equal(bip.getItem(PIN),host)
  field('Relay URL').onChange(first)
  assert.equal(field('Test connection'),undefined)
  assert.equal(saveOrigin(bip,first),false)
  assert.equal(active.getItem(keyName(first)),'a'.repeat(64))
  assert.equal(store.getItem('voice-v1'),'b'.repeat(64))
  assert.equal(store.getItem('voice-bip-v1'),'c'.repeat(64))
  bip.setItem(SELECTED,first)
  assert.equal(destination(bip),null)
})

test('a suspended service catches up, and rejects a stale or redirected health response',async t=>{
  const storage=phone()
  let resolve
  const original=globalThis.fetch
  t.after(()=>{globalThis.fetch=original})
  globalThis.fetch=()=>new Promise(done=>{resolve=done})
  requestCheck(storage,host)
  assert.ok(storage.getItem(CHECK))
  testPending(storage)
  await tick()
  const next=host.replace('demo','new')
  requestCheck(storage,next)
  resolve({body:{version:'0.4.1'}})
  await tick()
  assert.equal(storage.getItem(RESULT),'')
  testPending(storage)
  await tick()
  resolve({body:{version:'0.4.1'},redirected:true})
  await tick()
  assert.equal(saveOrigin(storage,next),false)
  assert.equal(saveOrigin(storage,host),false)
})
