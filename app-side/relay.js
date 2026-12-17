import { MAX_QUESTION } from '../lib/packet.js'
import { endpoint } from './endpoint.js'

const KEY = 'voice-v1'
let flight
let expiry

function renew() {
  if (expiry) clearTimeout(expiry)
  expiry=setTimeout(clear,260000)
}

function clear() {
  if (expiry) clearTimeout(expiry)
  expiry = flight = null
}

async function post(path, key, payload) {
  const headers = { 'Content-Type': 'application/json' }
  if (key) headers.Authorization = 'Bearer ' + key
  const response = await fetch({url: endpoint + path, method: 'POST', headers, body: JSON.stringify(payload || {})})
  return typeof response.body === 'string' ? JSON.parse(response.body) : response.body
}

export async function relay(msg) {
  const storage = settings.settingsStorage
  let key = storage.getItem(KEY)
  if (msg.op === 'avatar' || msg.op === 'avatarStatus') {
    if (!key) return {stage:'link'}
    if (flight) return {stage:'busy'}
    if (msg.op==='avatar' && !updating && (msg.slot===0 || msg.slot===1)) {
      const job = {stage:'checking'}
      avatar = updating = job
      refresh(key,msg,job).catch(()=>{ job.stage=job.stage+'Error' }).finally(()=>{
        if (updating===job) updating=null
      })
    }
    return {stage:avatar.stage,percent:avatar.percent,revision:avatar.revision,palette:avatar.palette}
  }
  if (msg.op === 'start') {
    clear()
    if (!key) {
      const link = await post('/link')
      if (!/^[0-9a-f]{64}$/.test(link.key)) throw Error()
      storage.setItem(KEY, link.key)
      key = link.key
    }
    const check = await post('/status',key)
    if (!check.ready || !msg.size) return {code:check.code,error:check.error,ready:check.ready}
    if (msg.size > MAX_QUESTION || msg.size < 1) return {error:'Clip size'}
    flight = {id:msg.id,binary:msg.binary===1, size:msg.size, encoded:4*Math.ceil(msg.size/3), audio:'', offset:0, part:0, stream:msg.stream===true,continuous:msg.stream===true && msg.continuous===true,
      growing:msg.stream===true && msg.continuous===true && msg.growing===true}
    renew()
    return flight.binary ? {ready:true,binary:1} : {ready:true}
  }
  const f = flight
  if (!f || f.id !== msg.id || !key) return {error:'Try again'}
  if (msg.op === 'cancel') {
    clear()
    if (f.job && f.stream) post('/result',key,{id:f.job,cancel:true}).catch(()=>{})
    return {}
  }
  if (f.binary!==(msg.binary===1)) return {error:'Link lost'}
  if (f.continuous) renew()
  if (msg.op === 'put' && !f.job && f.audio.length === msg.at && msg.chunk.length <= (f.binary ? msg.limit : 2800)) {
    if (f.binary && msg.rawLength!==Math.min(msg.limit*3/4,f.size-msg.at*3/4)) {
      clear()
      return {error:'Clip size'}
    }
    f.audio += msg.chunk
    if (f.audio.length > f.encoded) { clear(); return {error:'Clip size'} }
    if (f.audio.length !== f.encoded) return {next:f.audio.length}
    const start = Date.now()
    const result = await post('/turn',key,{audio:f.audio,stream:f.stream,continuous:f.continuous,growing:f.growing})
    f.audio = ''
    f.job = result.id
    return f.job ? {waiting:true, waitMs:Date.now()-start} : {error:result.error || 'Link phone'}
  }
  if (msg.op === 'get' && f.job && f.offset === msg.at) {
    if (f.binary && msg.part!==f.part) return {error:'Reply order'}
    let waitMs = 0
    if (!f.audio) {
      const start = Date.now()
      // Only count the time the watch actually waits, excluding overlapped work.
      const result = await (f.next || post('/result',key,{id:f.job,part:f.part}))
      f.next=null
      waitMs = Date.now()-start
      if (f!==flight) return {error:'Cancelled'}
      if (result.waiting) return {waiting:true}
      if (!result.audio || result.audio.length > 131072) return {error:result.error || 'No reply'}
      if ((result.part!=null || f.part>0 || result.more) && result.part!==f.part) return {error:'Reply order'}
      if (!f.part) f.joined=result.growing===true
      if ((f.joined && !f.growing) || f.joined!==(result.growing===true)) return {error:'Reply order'}
      f.more=result.more===true
      f.audio = result.audio
      if (f.binary) {
        const padding=f.audio.endsWith('==') ? 2 : f.audio.endsWith('=') ? 1 : 0
        f.rawSize=f.audio.length/4*3-padding
      }
      f.ms = result.ms
      f.relayMs = result.relayMs
      // Keep one clip ahead while the current one crosses Bluetooth. The
      // relay consumes each numbered part once, so reuse this exact promise.
      if (f.more && f.stream) {
        f.next=post('/result',key,{id:f.job,part:f.part+1})
          .catch(()=>({error:'Phone offline'}))
      }
    }
    const chunk = f.audio.slice(f.offset,f.offset+(f.binary ? msg.limit : 2600))
    f.offset += chunk.length
    const response={chunk,total:f.audio.length,ms:f.ms,relayMs:f.relayMs,at:msg.at,waitMs,part:f.part,more:f.more,...(f.joined ? {growing:true} : {})}
    if (f.binary) response.rawSize=f.rawSize
    if (f.offset === f.audio.length && f === flight) {
      if (!f.more) clear()
      else { f.audio=''; f.offset=0; f.part++ }
    }
    return response
  }
  return {error:'Link lost'}
}


// Keep the watch RPC short. The watch polls this job independently while idle.
let avatar = {stage:'failed'}, updating
function bounded(task, ms) {
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Avatar timeout')),ms)
    task.then(result=>{clearTimeout(timer);resolve(result)},error=>{clearTimeout(timer);reject(error)})
  })
}
async function refresh(key,msg,job) {
  const response = await bounded(post('/avatar',key,{revision:msg.revision,theme:true,edge:224}),60000)
  if (response.error || flight) { job.stage='busy'; return }
  const revision = response.revision
  if (!/^[a-f0-9]{64}$/.test(revision)) { job.stage='pending'; return }
  job.palette=typeof response.palette==='string' && /^[a-f0-9]{12}$/.test(response.palette) ? response.palette : ''
  job.revision=revision
  if (revision===msg.revision) { job.stage='current'; return }
  const slot = msg.slot
  const edge = response.edge===224 ? 224 : 176
  job.stage='download'
  // Separate the two sheet formats and both slots, keeping disk use bounded.
  const name='muse-'+edge+'-'+slot+'.png'
  const raw='data://download/source-'+edge+'-'+slot+'.png'
  const target='data://download/'+name
  function download(filePath) {
    return bounded(new Promise((ok,fail)=>{
      const task = network.downloader.downloadFile({
        url:endpoint+'/portrait',filePath,timeout:60000,
        headers:{Authorization:'Bearer '+key,'X-Muse-Revision':revision,'Cache-Control':'no-cache, no-store'}
      })
      task.onSuccess = ev=>Number(ev.statusCode)===200 ?
        ok(ev.filePath || ev.tempFilePath || filePath) : fail()
      task.onFail = fail
    }),65000)
  }
  const interrupted=()=>flight || settings.settingsStorage.getItem(KEY)!==key
  const filePath=await download(raw)
  if (interrupted()) { job.stage='busy'; return }
  if (typeof image==='undefined' || !image || typeof image.convert!=='function') {
    job.stage='noConverter'
    return
  }
  job.stage='convert'
  // Keep the downloaded PNG separate from the native file sent over BLE.
  let destination=target
  async function convert(source) {
    const result=await image.convert({filePath:source,targetFilePath:destination})
    if (result===false) throw Error('Conversion rejected')
    return result
  }
  let result
  try {
    result=await bounded(convert(filePath),45000)
  } catch (error) {
    // Never overlap two conversions after a timeout. On an explicit rejection,
    // retry in place on phones that require the downloader's resolved path.
    if (error && error.message==='Avatar timeout') { job.stage='convertTimeout'; return }
    if (interrupted()) { job.stage='busy'; return }
    job.stage='download'
    const source=await download(target)
    if (interrupted()) { job.stage='busy'; return }
    destination=source===name || source.endsWith('/'+name) ? source : target
    job.stage='convert'
    try {
      result=await bounded(convert(source),45000)
    } catch (retry) {
      job.stage=retry && retry.message==='Avatar timeout' ? 'convertTimeout' : 'convertError'
      return
    }
  }
  job.stage='metadata'
  if (interrupted()) { job.stage='busy'; return }
  const path=(result && result.targetFilePath) || destination
  if (typeof path!=='string' || !(path===name || path.endsWith('/'+name))) {
    job.stage='badPath'
    return
  }
  const rawSize=result && (result.options && result.options.size || result.size)
  const size=Number(rawSize) || 0
  if (size<0 || size>(edge===224 ? 2457600 : 1600000)) { job.stage='size'; return }
  job.stage='outbox'
  const outbox = transferFile.getOutbox ? transferFile.getOutbox() : transferFile.outbox
  const file = outbox.enqueueFile(path,{type:'muse',slot,revision,size,edge,palette:job.palette})
  if (!file || !file.on) { job.stage='outboxError'; return }
  job.stage='transfer'
  await new Promise(resolve=>{
    let timer, done=false
    const finish=stage=>{
      if (done) return
      done=true
      clearTimeout(timer)
      job.stage=stage
      resolve()
    }
    const deadline=Date.now()+600000
    const reset=()=>{
      clearTimeout(timer)
      timer=setTimeout(()=>{
        finish('stalled')
        try { file.cancel() } catch (_) {}
      },Math.max(0,Math.min(job.percent==null ? 600000 : 90000,deadline-Date.now())))
    }
    const state=value=>{
      if (value==='transferred') finish('sent')
      if (value==='error' || value==='canceled') finish('failed')
    }
    reset()
    file.on('change',ev=>state(ev.data.readyState))
    try {
      file.on('progress',ev=>{
        const n=Math.floor(100*ev.data.loadedSize/(size || ev.data.fileSize || file.fileSize))
        if (done || !(n>=0 && n<=100) || n<=job.percent) return
        job.percent=n
        reset()
      })
    } catch (_) {}
    state(file.readyState)
  })
}
