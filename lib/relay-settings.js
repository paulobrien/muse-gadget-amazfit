// Shared by the Zepp settings page and the phone companion. No token goes
// into any editable field. Bind a phone credential to exactly one origin.
export const SELECTED='muse-origin-v1'
export const DRAFT='muse-origin-draft'
export const CHECK='muse-origin-check'
export const RESULT='muse-origin-result'
export const PIN='muse-linked-origin'
export const keyName=origin=>'muse-phone:'+origin

export function originOf(value) {
  if (typeof value!=='string') return ''
  const s=value.trim().toLowerCase()
  // Two DNS labels only. No credentials, port, path, query, fragment or escapes.
  if (!/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev\/?$/.test(s)) return ''
  return s.replace(/\/$/,'')
}

export function readState(storage,key) {
  try { return JSON.parse(storage.getItem(key)) || {} } catch (_) { return {} }
}

export function requestCheck(storage,origin) {
  const url=originOf(origin)
  if (!url) return false
  storage.setItem(RESULT,'')
  storage.setItem(CHECK,JSON.stringify({url,at:Date.now()}))
  return true
}

export function canSave(storage,url) {
  const pin=storage.getItem(PIN)
  const check=readState(storage,CHECK), result=readState(storage,RESULT)
  return !!url && url===originOf(url) && (!pin || pin===url) &&
    check.url===url && check.at===result.at && result.url===url && result.ok===true
}

export function saveOrigin(storage,url) {
  if (!canSave(storage,url)) return false
  storage.setItem(SELECTED,url)
  return storage.getItem(SELECTED)===url
}

export function scoped(storage,model) {
  const prefix='muse-'+model+'-'
  return {
    getItem:key=>storage.getItem(prefix+key),
    setItem:(key,value)=>storage.setItem(prefix+key,value)
  }
}
