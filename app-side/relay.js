import { MAX_QUESTION } from '../lib/packet.js'
import { endpoint } from './endpoint.js'

const KEY = 'voice-v1'
let flight
let expiry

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
    return {stage:avatar.stage,percent:avatar.percent}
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
    flight = {id:msg.id, encoded:4*Math.ceil(msg.size/3), audio:'', offset:0}
    expiry = setTimeout(clear,260000)
    return {ready:true}
  }
  const f = flight
  if (!f || f.id !== msg.id || !key) return {error:'Try again'}
  if (msg.op === 'cancel') { clear(); return {} }
  if (msg.op === 'put' && !f.job && f.audio.length === msg.at && msg.chunk.length <= 2800) {
    f.audio += msg.chunk
    if (f.audio.length > f.encoded) { clear(); return {error:'Clip size'} }
    if (f.audio.length !== f.encoded) return {next:f.audio.length}
    const start = Date.now()
    const result = await post('/turn',key,{audio:f.audio})
    f.audio = ''
    f.job = result.id
    return f.job ? {waiting:true, waitMs:Date.now()-start} : {error:result.error || 'Link phone'}
  }
  if (msg.op === 'get' && f.job && f.offset === msg.at) {
    let waitMs = 0
    if (!f.audio) {
      const start = Date.now()
      const result = await post('/result',key,{id:f.job})
      waitMs = Date.now()-start
      if (result.waiting) return {waiting:true}
      if (!result.audio || result.audio.length > 131072) return {error:result.error || 'No reply'}
      f.audio = result.audio
      f.ms = result.ms
      f.relayMs = result.relayMs
    }
    const chunk = f.audio.slice(f.offset,f.offset+2600)
    f.offset += chunk.length
    if (f.offset === f.audio.length && f === flight) clear()
    return {chunk,total:f.audio.length,ms:f.ms,relayMs:f.relayMs,at:msg.at,waitMs}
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
  const response = await bounded(post('/avatar',key,{revision:msg.revision}),60000)
  if (response.error || flight) { job.stage='busy'; return }
  const revision = response.revision
  if (!/^[a-f0-9]{64}$/.test(revision)) { job.stage='pending'; return }
  if (revision===msg.revision) { job.stage='current'; return }
  const slot = msg.slot
  job.stage='download'
  const filePath = 'data://download/muse-sheet.png'
  await bounded(new Promise((ok,fail)=>{
    const task = network.downloader.downloadFile({
      url:endpoint+'/portrait',filePath,timeout:60000,
      headers:{Authorization:'Bearer '+key,'X-Muse-Revision':revision}
    })
    task.onSuccess = ev=>Number(ev.statusCode)===200 ? ok() : fail()
    task.onFail = fail
  }),65000)
  job.stage='convert'
  const result = await bounded(image.convert({filePath,targetFilePath:'data://download/muse-'+slot+'.png'}),45000)
  if (flight || settings.settingsStorage.getItem(KEY)!==key) { job.stage='busy'; return }
  const size = result.options.size
  if (!(size>0 && size<=1600000)) { job.stage='size'; return }
  const outbox = transferFile.getOutbox ? transferFile.getOutbox() : transferFile.outbox
  job.stage='transfer'
  const file = outbox.enqueueFile(result.targetFilePath,{type:'muse',slot,revision,size})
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
        const n=Math.floor(100*ev.data.loadedSize/size)
        if (done || !(n>=0 && n<=100) || n<=job.percent) return
        job.percent=n
        reset()
      })
    } catch (_) {}
    state(file.readyState)
  })
}
