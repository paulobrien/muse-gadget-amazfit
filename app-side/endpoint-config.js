import { scoped, CHECK, RESULT, SELECTED, PIN, originOf, readState, keyName } from '../lib/relay-settings.js'
let model
export function selectModel(value) {
  if (value!=='active' && value!=='bip') throw Error('Missing watch model')
  model=value
}
export const phoneStorage=()=>scoped(settings.settingsStorage,model)

let pending

// Only the Side Service has Zepp's documented network API. A watch request
// can also pick up a pending test when the service was asleep during a change.
export function testPending(storage) {
  const raw=storage.getItem(CHECK)
  if (!raw) return
  const test=readState(storage,CHECK)
  const done=readState(storage,RESULT)
  const url=originOf(test.url)
  if (!url || url!==test.url || !Number.isFinite(test.at) ||
      (test.at===done.at && url===done.url) || pending===raw) return
  if (test.at>Date.now() || Date.now()-test.at>120000) {
    storage.setItem(RESULT,JSON.stringify({url,at:test.at,ok:false}))
    return
  }
  pending=raw
  let complete=false
  const finish=ok=>{
    if (complete) return
    complete=true
    clearTimeout(timer)
    if (pending===raw) pending=null
    if (storage.getItem(CHECK)===raw) storage.setItem(RESULT,JSON.stringify({url,at:test.at,ok}))
  }
  const timer=setTimeout(()=>finish(false),10000)
  Promise.resolve().then(()=>fetch({url:url+'/health',method:'GET'})).then(response=>{
    const body=typeof response.body==='string' ? JSON.parse(response.body) : response.body
    const status=response.statusCode || response.status
    finish(!!body && (!status || Number(status)===200) && !response.redirected &&
      (!response.url || response.url===url+'/health') && body.version==='0.4.1')
  }).catch(()=>finish(false))
}

export function listen(rawStorage,target) {
  selectModel(target)
  const storage=scoped(rawStorage,target)
  const onChange=event=>{ if (!event || !event.key || event.key.endsWith(CHECK)) testPending(storage) }
  if (rawStorage.addListener) rawStorage.addListener('change',onChange)
  testPending(storage)
  return ()=>{if (rawStorage.removeListener) rawStorage.removeListener('change',onChange)}
}

export function destination(storage) {
  testPending(storage)
  const url=originOf(storage.getItem(SELECTED))
  const pin=storage.getItem(PIN)
  if (!url || (pin && pin!==url)) return null
  return {url,key:keyName(url)}
}

export function remember(storage,route,key) {
  if (storage.getItem(SELECTED)!==route.url) throw Error('Relay changed')
  const pin=storage.getItem(PIN)
  if (pin && pin!==route.url) throw Error('Relay locked')
  storage.setItem(PIN,route.url)
  storage.setItem(route.key,key)
  if (storage.getItem(route.key)!==key) throw Error('Phone link not saved')
}
