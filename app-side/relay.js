import { MAX_QUESTION } from '../lib/packet.js'
import { encode, decode, restoreQuestion, packLengths, restoreLengths } from '../lib/audio-wire.js'
import { destination, remember, phoneStorage } from './endpoint-config.js'

// The origin is locked when a phone credential is created. Never read an
// editable field between audio batches or during a background download.
let endpoint, KEY
let flight
let expiry, preflight, receipt, conversation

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

// Keep one HTTPS request in flight. A small queue absorbs bursts while
// Bluetooth is busy. Never fetch a part twice or wait for a fuller batch.
function fill(f,key) {
  if (f!==flight || f.pending || f.done || f.queue.length>=(f.binary && f.joined ? 3 : 1)) return
  const part=f.remote
  const start=Date.now()
  const read=()=>post('/result',key,{id:f.job,part})
  f.pending=read().then(result=>{
    // One extra long poll fits within the watch RPC timeout. A fast empty
    // response still goes through the watch's normal retry backoff.
    const ms=Date.now()-start
    if (f===flight && result.waiting && ms>=2500 && ms<=4200) return read()
    return result
  }).catch(()=>({error:'Phone offline'})).then(result=>{
    f.pending=null
    if (f!==flight) return
    if (result.waiting) {
      if (!f.queue.length) f.queue.push({waiting:true})
      return
    }
    if (result.finished===true && f.multi && f.early && f.joined && result.part===part &&
        !result.audio && !result.more && !result.error && result.growing) {
      f.done=true
      f.queue.push(result)
      return
    }
    let error=result.error
    if (!error && (typeof result.audio!=='string' || !result.audio || result.audio.length>131072 ||
        result.audio.length%4 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(result.audio) ||
        !(result.ms>0 && result.ms<=16000))) error='No reply'
    if ((result.part!=null || part || result.more) && result.part!==part && !error) error='Reply order'
    if (!part) f.joined=result.growing===true
    if (!error && ((f.joined && !f.growing) || f.joined!==(result.growing===true))) error='Reply order'
    if (error) {
      f.done=true
      f.queue.push({error})
      return
    }
    f.remote++
    f.queue.push(result)
    f.done=!result.more || !f.stream
    if (part>0 && f.queue.reduce((sum,x)=>sum+x.audio.length,0)<16384) fill(f,key)
  })
}

function take(f) {
  const first=f.queue.shift()
  if (!first || first.finished || first.error || first.waiting || !f.binary || !f.joined) return first
  // Only consecutive packets from the same encoder can share a transmission.
  // Decode each Base64 string separately to remove its padding.
  const list=[first]
  let length=first.audio.length,ms=first.ms
  while (f.queue.length) {
    const next=f.queue[0]
    if (list[list.length-1].seal || !next.audio || length+next.audio.length>32768 || ms+next.ms>16000) break
    list.push(f.queue.shift())
    length+=next.audio.length
    ms+=next.ms
  }
  if (length>32768 || (list.length===1 && !f.compact)) return first
  const data=new Uint8Array(length/4*3)
  let used=0
  for (const batch of list) used=decode(batch.audio,data,used)
  const last=list[list.length-1]
  const raw=data.subarray(0,used)
  const compact=f.compact && packLengths(raw)
  if (list.length===1 && !compact) return first
  return {audio:encode(compact || raw),packed:!!compact,ms,seal:last.seal,more:last.more,relayMs:last.relayMs,followUp:last.followUp===true}
}

function saveReceipt(f) {
  const stats=f.lean && f.original && Number.isFinite(f.recordKbps) ? {recordKbps:f.recordKbps,questionBytes:f.original,uploadBytes:f.size} : {}
  receipt={id:f.id,job:f.job,stats,smooth:f.smooth,until:Date.now()+180000}
}

// Best-effort telemetry is separate from the audio and image payloads.
function reportAvatar(key,job,action,bytes) {
  if (!job.origin) return
  try { if (phoneStorage().getItem(KEY)!==key) return } catch (_) { return }
  post('/avatar-event',key,{origin:job.origin,screen:job.screen,part:job.part,action,
    percent:job.percent,attempt:job.attempt,bytes,elapsedMs:Date.now()-job.started,
    dueMs:job.dueMs,lateMs:job.lateMs,skipped:job.skipped}).catch(()=>{})
}

const LAST='muse-hourly-v1'
function lastSync(storage) {
  try { return JSON.parse(storage.getItem(LAST)) || {} } catch (_) { return {} }
}

// A scheduled check may authorise one temporary preview for the exact
// watch baseline it saw. Never save the phone credential in the hint.
const HINT='muse-still-hint-v1'
const id64=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value)
const sameOutfit=(a,b)=>!!(a && b && id64(a.outfit) && a.outfit===b.outfit)
function takeHint(storage,msg,entry,note) {
  try {
    const raw=storage.getItem(HINT)
    if (raw) storage.setItem(HINT,'')
    if (!Number.isInteger(msg.instant) || msg.instant<=0) return note('noBaseline')
    if (!raw) return note('noHint')
    const hint=JSON.parse(raw)
    if (!hint || !Number.isFinite(hint.at) || !id64(hint.revision) ||
        !id64(hint.preview) || hint.preview===hint.revision) return note('hintInvalid')
    if (hint.at>Date.now() || Date.now()-hint.at>=3600000) return note('hintExpired')
    if (hint.base!==msg.revision || hint.revision===msg.revision) return note('baseChanged')
    if (hint.slot!==msg.slot) return note('slotChanged')
    if (!entry || !entry.size) return note('fileMissing')
    if (entry.parent!==hint.revision || entry.asset!==hint.preview ||
        (hint.outfit && !sameOutfit(hint,entry))) return note('fileChanged')
    note('instant')
    return hint
  } catch (_) { return note('hintInvalid') }
}

// Limit repeated paid wakeups for outfits that never publish all five poses.
// A manual test always gets its own complete window.
function retryIncomplete(msg,storage,key,job,response,missing) {
  if (!missing.size || job.yielding || flight || conversation || storage.getItem(KEY)!==key) return
  const report=action=>reportAvatar(key,{...job,part:'muse'},action)
  const cooldown='muse-incomplete-v1'
  if (!job.retryIndex && !job.test) {
    try {
      const last=JSON.parse(storage.getItem(cooldown) || 'null')
      const scope=response.outfit || response.revision
      if (last && last.scope===scope && last.at<=job.started && job.started-last.at<21600000)
        return report('cooldown')
      storage.setItem(cooldown,JSON.stringify({at:job.started,scope}))
    } catch (_) {}
  }
  for (const action of missing) report(action)
  deferLookup(msg,storage,key,job.firstLookup,job.retryIndex)
}

// Full deliveries always check the current authenticated revision.
function freshFile(storage,name,max) {
  let entry
  try { entry=JSON.parse(storage.getItem('muse-native-v1-'+name)) } catch (_) {}
  if (entry && entry.path==='data://download/'+name && Number.isInteger(entry.size) &&
      entry.size>=0 && entry.size<=max && Number.isFinite(entry.at) &&
      entry.at<=Date.now() && Date.now()-entry.at<86400000) return entry
}

// Validate the current outfit first. Conversion and download can finish
// during a closed-page wake, but only the open page may enqueue these files.
async function prepareOutfit(msg,storage,key,job,mark) {
  const available=()=>!job.yielding && !flight && !conversation && storage.getItem(KEY)===key
  const data={origin:job.origin,screen:job.screen,started:job.started,background:true,prepare:true}
  // Keep the last usable hint while Zepp is waiting for the next lookup.
  const response=await bounded(post('/avatar',key,{origin:job.origin,screen:job.screen,theme:true,edge:224,
    revision:msg.revision,extras:true,preview:true,test:job.test,outfitInfo:true}),60000)
  if (!available() || response.error) return mark('busy',null)
  const parent=response.revision
  if (response.edge===224 && parent===null) {
    mark('pending',null)
    deferLookup(msg,storage,key,job.firstLookup,job.retryIndex)
    return
  }
  if (response.edge!==224 || !/^[a-f0-9]{64}$/.test(parent)) return mark('lookupError',null)
  const changed=msg.revision!==parent
  try {
    const previous=JSON.parse(storage.getItem(HINT) || 'null')
    if (!changed || !sameOutfit(previous,response)) storage.setItem(HINT,'')
  } catch (_) {}
  const slot=changed ? 1-msg.slot : msg.slot
  const identified=id64(response.outfit)
  const missing=new Set()
  if (response.lastKnown===true) missing.add('lastKnown')
  if (identified) {
    if (response.breathing===true) missing.add('waitIdle')
    if (response.motionMask!==3) missing.add('waitMotion')
    if (response.extraMask!==7 || !id64(response.extra)) missing.add('waitExtra')
    if (job.test && !changed) missing.add('sameOnWatch')
  }
  const retry=()=>retryIncomplete(msg,storage,key,job,response,missing)
  const parts=[]
  if (changed || job.test) parts.push('preview')
  if (changed || job.test || msg.upgrade) parts.push('muse')
  if ((changed || job.test || !msg.poses) && response.motionMask!==0) parts.push('motion')
  if (/^[a-f0-9]{64}$/.test(response.extra) && (changed || job.test || msg.extraRevision!==response.extra)) parts.push('extra')
  if (!parts.length) { mark('current',null);retry();return }
  job.total=parts.length
  job.count=0
  for (const part of parts) {
    if (!available()) break
    job.part=part
    mark('preparing',null)
    const sub={...data,part,stage:'checking'}
    try {
      if (part==='preview' || part==='muse') {
        if (part==='preview' && (!id64(response.preview) || response.preview===parent)) {
          const entry=freshFile(storage,'muse-still-224-'+slot+'.png',262144)
          sub.stage=sameOutfit(entry,response) ? 'cached' : 'missing'
        } else await transferSheet(key,{slot},sub,response,part==='preview')
      } else {
        const entry=freshFile(storage,'muse-'+part+'-224-'+slot+'.png',2457600)
        const expected=part==='extra' ? response.extra : response.motionRevision
        const exact=id64(expected) && entry && entry.asset===expected
        if (entry && (identified && exact || entry.parent===parent && (!expected || exact))) {
          sub.stage='cached'
          reportAvatar(key,sub,'cacheHit',entry.size)
        } else await refresh(key,{slot,parent,motion:true,extra:part==='extra',revision:''},sub)
      }
    } catch (_) { sub.stage='error' }
    if (sub.stage==='cached') job.count++
    if (identified && sub.stage!=='cached' && part!=='preview')
      missing.add(part==='motion'?'waitMotion':part==='extra'?'waitExtra':'waitIdle')
    if (part==='preview' && changed && available()) {
      if (sub.stage!=='cached') reportAvatar(key,sub,'previewMiss')
      else try {
        const entry=freshFile(storage,'muse-still-224-'+slot+'.png',262144)
        if (!entry || !entry.size || !(entry.asset===response.preview || sameOutfit(entry,response)))
          throw Error('No matching still')
        storage.setItem(HINT,JSON.stringify({at:job.started,base:msg.revision,slot,outfit:entry.outfit,
          revision:entry.parent,preview:entry.asset,palette:response.palette}))
        reportAvatar(key,sub,'hintSaved')
      } catch (_) { reportAvatar(key,sub,'hintFailed') }
    }
    reportAvatar(key,sub,sub.stage==='cached' ? 'cached' : 'cacheFailed')
    // A timed out native converter could still be writing its destination.
    if (sub.stage==='convertTimeout') return mark('prepared',null)
  }
  mark('prepared',null)
  retry()
}

// Only the companion waits. No watch wake-ups or held network requests.
// Each deadline is relative to the first lookup, including its network time.
const retryOffsets=[60000,180000,300000,600000]
const retryGrace=30000
const retryEnd=retryOffsets[retryOffsets.length-1]+retryGrace
let pendingLookup=null
function cancelLookup() {
  if (!pendingLookup) return
  const next=pendingLookup
  pendingLookup=null
  clearTimeout(next.timer)
  next.note('timerCancelled')
}

function deferLookup(msg,storage,key,firstLookup,index) {
  const elapsed=Date.now()-firstLookup
  if (elapsed<0 || pendingLookup || index>=retryOffsets.length) return
  const dueMs=retryOffsets[index]
  const note=(action,lateMs,skipped)=>reportAvatar(key,{
    started:firstLookup,origin:msg.test?'test':'hourly',screen:'unknown',part:'muse',
    dueMs,lateMs,skipped
  },action)
  // The previous lookup itself may have finished late. Queue a zero-delay
  // callback so hourly() can release its lock before the catch-up starts.
  if (elapsed>retryEnd) return note('timerExpired',elapsed-dueMs,retryOffsets.length-index)
  const next={firstLookup,retryIndex:index+1,note}
  next.timer=setTimeout(()=>{
    if (pendingLookup!==next) return
    pendingLookup=null
    const age=Date.now()-firstLookup
    try { if (storage.getItem(KEY)!==key) return } catch (_) { return }
    if (age<0 || updating || lastSync(storage).at!==msg.at) return note('timerCancelled')
    if (age<dueMs) return deferLookup(msg,storage,key,firstLookup,index)
    if (age>retryEnd) return note('timerExpired',age-dueMs,retryOffsets.length-index)
    // One lookup covers all missed deadlines and any slot within 30s.
    // Leave later attempts anchored to the original alarm without a burst.
    while (next.retryIndex<retryOffsets.length &&
           retryOffsets[next.retryIndex]<=age+retryGrace) next.retryIndex++
    note('timerFired',age-dueMs,next.retryIndex-index-1)
    return hourly(msg,storage,key,next).catch(()=>{})
  },Math.max(0,dueMs-elapsed))
  pendingLookup=next
  note('timerSet')
}

async function hourly(msg,storage,key,retry=null) {
  const {at,slot,revision}=msg
  if (!Number.isFinite(at) || at<=0) return
  const prior=lastSync(storage)
  if (updating || (retry ? prior.at!==at : prior.at===at)) return
  if (!retry) cancelLookup()
  // A pending inbox is consumed at launch. Do not queue more copies of
  // the same files every hour if the app hasn't been opened.
  let job
  const pending=prior.pending
  const mark=(stage,queued=pending,percent)=>{
    try { storage.setItem(LAST,JSON.stringify({at,stage,percent,pending:queued,retries:job && job.retries,count:job && job.count,total:job && job.total,
      ...(job && job.preview ? {part:job.part,attempt:job.attempt,still:!!job.delivered,cache:job.cache} : {})})) } catch (_) {}
  }
  if (!key) return mark('link')
  // A lost Done cannot leave an expired five-minute conversation blocking updates.
  if (conversation && conversation.until<=Date.now()) conversation=null
  if (flight || conversation) return mark('busy')
  if ((slot!==0 && slot!==1) || !/^[0-9a-f]{64}$/.test(revision)) return mark('empty')
  const recent=pending && pending.base===revision && pending.slot===slot &&
    at>=pending.at && at-pending.at<86400000
  let staged=null
  job={stage:'checking',background:true,base:revision,force:msg.test===true || msg.upgrade===true,
    preview:msg.preview===true,test:msg.test===true,only:msg.stillOnly===true,
    origin:msg.test ? 'test' : 'hourly',screen:msg.screen,started:Date.now(),
    queued:recent && !msg.test ? pending.target : null,
    note:(stage,percent)=>mark(stage,staged,percent)}
  job.firstLookup=retry ? retry.firstLookup : job.started
  job.retryIndex=retry ? retry.retryIndex : 0
  job.retries=retry ? (prior.retries || 0)+1 : 0
  updating=job
  if (retry) {
    // The screen was sampled at the original wake only.
    job.screen='unknown'
    reportAvatar(key,{...job,part:'muse',started:job.firstLookup},'retry')
  }
  mark('lookup',recent ? pending : null)
  try {
    if (msg.prefetch===true) {
      job.prefetch=true
      return await prepareOutfit(msg,storage,key,job,mark)
    }
    if (job.only) {
      // A single wake has exactly one BLE target, even after an error.
      job.force=job.test
      job.part='preview'
      const target={revision,slot:1-slot}
      await refresh(key,target,job)
      if (job.stage==='current') return mark(msg.upgrade?'previewCurrent':'current',null)
      if (job.stage==='queued') { reportAvatar(key,job,'queued'); return mark('previewQueued',pending) }
      const sent=job.stage==='sent'
      job.delivered=sent
      const outcome=sent?'previewSent':job.stage==='missing'?'missing':syncError(job.stage)
      if (sent) staged={base:revision,slot,at,target:job.revision}
      mark(outcome,staged,job.percent)
      reportAvatar(key,job,sent?'sent':outcome)
      // Prepare idle on the phone only, after the preview result is durable.
      // Use the inactive file, even if the watch never consumes the preview.
      if (job.response && (sent || ['failed','missing','convertError','size','badPath'].includes(job.stage)) &&
          !flight && !conversation && storage.getItem(KEY)===key) {
        const idle={background:true,prepare:true,origin:job.origin,screen:job.screen,started:job.started}
        try { await transferSheet(key,target,idle,job.response,false) } catch (_) {}
        job.cache=idle.stage==='cached' ? 'cached' : 'cacheFailed'
        mark(outcome,staged,job.percent)
        reportAvatar(key,idle,job.cache)
      }
      return
    }
    await refresh(key,{revision,slot:1-slot},job)
    const changed=job.stage==='sent'
    if (job.stage==='queued') return mark('queued',pending)
    if (!changed && job.stage!=='current') return mark(syncError(job.stage),null,job.percent)
    const extra=msg.extras && job.extra && (changed || job.extra!==msg.extraRevision)
    if (!changed && msg.poses && !extra) return mark('current',null)
    if (changed) {
      staged={base:revision,slot,at,target:job.revision}
      mark('partial',staged)
    }
    if (flight || conversation || storage.getItem(KEY)!==key) return
    const parent=job.revision
    let sent=0, missed=false, failure
    for (const kind of [false,true]) {
      if (kind ? !extra : (!changed && msg.poses)) continue
      if (flight || conversation || storage.getItem(KEY)!==key) { missed=true; break }
      job.stage='checking'
      job.part=kind ? 'extra' : 'motion'
      job.attempt=job.percent=undefined
      await refresh(key,{motion:true,extra:kind,revision:'',parent,slot:changed ? 1-slot : slot},job)
      if (job.stage==='sent') sent++
      else {
        missed=true
        if (job.preview && job.stage!=='pending')
          failure={part:job.part,attempt:job.attempt,stage:syncError(job.stage),percent:job.percent}
        // An unavailable or definitively failed pose must not suppress
        // an independent reaction sheet. Never overlap uncertain transfers.
        if (!['pending','failed','convertError','size','badPath'].includes(job.stage)) break
      }
    }
    if (failure) {
      job.part=failure.part
      job.attempt=failure.attempt
      return mark(failure.stage,staged,failure.percent)
    }
    if (sent) return mark(missed ? 'poses' : 'sent',{base:revision,slot,at,target:parent})
    mark(changed ? 'partial' : syncError(job.stage),staged,job.percent)
  } catch (_) {
    const outcome=staged && !job.preview ? 'partial' : syncError(job.stage)
    mark(outcome,staged,job.percent)
    if (job.only) reportAvatar(key,job,outcome)
  }
  finally { if (updating===job) updating=null }
}

function syncError(stage) {
  if (stage==='pending' || stage==='busy' || stage==='stalled' || stage==='cancelled') return stage
  if (stage==='listener') return stage
  if (stage==='checking') return 'lookupError'
  if (stage==='download') return 'downloadError'
  if (stage==='outbox' || stage==='outboxError') return 'outboxError'
  if (stage==='failed' || stage==='transfer' || stage==='transferError') return 'failedFile'
  if (stage==='convert' || stage==='convertError' || stage==='convertTimeout') return 'convertError'
  return 'error'
}

export async function relay(msg) {
  const storage = phoneStorage()
  const route=destination(storage)
  if (!route) return msg.op==='setup' ? {step:'settings'} : {stage:'link',error:'Set relay in Zepp'}
  if (endpoint && endpoint!==route.url && (flight || updating || conversation || storage.getItem(KEY)))
    return {error:'Reopen Muse'}
  endpoint=route.url
  KEY=route.key
  let key = storage.getItem(KEY)
  if (['avatar','avatarStatus','preflight','start'].includes(msg.op)) {
    cancelLookup()
    if (updating && updating.prefetch) updating.yielding=true
  }
  if (msg.op==='setup') {
    if (!key && !msg.begin) return {step:'computer'}
    if (!key) {
      const link=await post('/link')
      if (!id64(link.key)) throw Error('Setup unavailable')
      remember(storage,route,link.key)
      key=link.key
    }
    const result=await post('/status',key,{setup:true})
    // The original Active profile returns a code or ready instead of step.
    if (result.ready===true) return {step:'ready'}
    if (result.error==='Pair Muse') return {step:'muse'}
    if (!result.step && result.code) return {step:'active',code:result.code}
    return {step:result.step,code:result.code}
  }
  if (msg.op==='avatarReceipt') {
    if (key && ['installed','kept','rejected'].includes(msg.action))
      reportAvatar(key,{origin:'foreground',part:msg.part,started:Date.now()},msg.action)
    return {}
  }
  if (msg.op==='hourlyStatus') {
    const {at,stage,percent,part,attempt,still,cache,count,total,retries}=lastSync(storage)
    return {at,stage,percent,part,attempt,still,cache,count,total,retries}
  }
  if (msg.op==='hourly') return hourly(msg,storage,key)
  if (msg.op==='conversation') {
    const c=conversation
    if (!key || !c || c.id!==msg.id || !['done','speak','ready'].includes(msg.action)) return {}
    if (msg.action==='done') conversation=null
    return post('/conversation',key,{id:c.job,action:msg.action})
  }
  if (msg.op==='timing') {
    const current=receipt
    if (!current || current.id!==msg.id || current.until<=Date.now() || !key) return {}
    // A late clip can start after the download report. Each message has
    // its own one-shot slot, and the original receipt expiry never moves.
    const numeric=(data,names)=>{
      const out={}
      for (const name of names) if (Number.isFinite(data[name])) out[name]=data[name]
      return out
    }
    if (msg.playback) {
      if (!current.smooth || current.played) return {}
      current.played=true
      const playback=numeric(msg.playback,['files','joined','switches','reserveMs','maxGapMs','maxWaitMs',
        'maxSwitchMs','totalWaitMs','totalSwitchMs','partial'])
      const rows=msg.playback.edges
      playback.edges=Array.isArray(rows) ? rows.slice(0,6).filter(r=>Array.isArray(r) && r.length===5 && r.every(Number.isInteger)) : []
      post('/timing',key,{id:current.job,playback}).catch(()=>{})
      return {}
    }
    if (current.reported) return {}
    current.reported=true
    const {totalMs,startMs,audibleMs,uploadMs,firstDataMs,up,down}=msg
    const rx=current.smooth && msg.rx ? numeric(msg.rx,['linkMs','linkWaitMs','batches','phoneWaitMs',
      'maxPhoneWaitMs','maxTransferMs','firstVerifiedMs','secondVerifiedMs']) : undefined
    post('/timing',key,{id:current.job,...current.stats,totalMs,startMs,audibleMs,uploadMs,firstDataMs,up,down,rx}).catch(()=>{})
    return {}
  }
  if (msg.op === 'avatar' || msg.op === 'avatarStatus') {
    if (!key) return {stage:'link'}
    if (flight) return {stage:'busy'}
    if (updating && updating.background) {
      // When the app opens, follow a live transfer. If Zepp suspended its
      // timeout while closed, clean up a stalled file before retrying.
      if (updating.stopStalled && Date.now()-updating.lastProgress>=45000) updating.stopStalled()
      return {stage:'background',percent:updating.percent}
    }
    if (msg.op==='avatar' && !updating && (msg.slot===0 || msg.slot===1)) {
      // The watch has drained its inbox. A queued receipt can no longer
      // suppress a later hourly retry if the watch still has the old file.
      const receipt=lastSync(storage)
      if (receipt.pending) {
        try { storage.setItem(LAST,JSON.stringify({...receipt,pending:null})) } catch (_) {}
      }
      const job = {stage:'checking',origin:'foreground',started:Date.now()}
      avatar = updating = job
      refresh(key,msg,job).catch(()=>{ job.stage=job.stage+'Error' }).finally(()=>{
        if (job.part) reportAvatar(key,job,job.stage==='sent'?'sent':syncError(job.stage))
        if (updating===job) updating=null
      })
    }
    return {stage:avatar.stage,percent:avatar.percent,revision:avatar.revision,keepPreview:avatar.keepPreview,palette:avatar.palette,extra:avatar.extra}
  }
  // A status check during recording carries no audio. Reuse it once for
  // the same linked phone. Never create a link or start a turn here.
  if (msg.op==='preflight') {
    if (key && !flight) {
      const probe={key,at:Date.now()}
      preflight=probe
      probe.pending=post('/status',key,msg.flow===1 ? {prepare:1} : {}).then(result=>result.ready===true).catch(()=>false)
    }
    return {}
  }
  if (msg.op === 'start') {
    clear()
    if (!key) {
      const link = await post('/link')
      if (!/^[0-9a-f]{64}$/.test(link.key)) throw Error()
      storage.setItem(HINT,'')
      remember(storage,route,link.key)
      key = link.key
    }
    const probe=preflight
    preflight=null
    const age=probe ? Date.now()-probe.at : -1
    let warm=false
    if (msg.size && probe && probe.key===key && age>=0 && age<35000) {
      // A quick Stop may cross the first status response. Give it a
      // bounded head start, then use the ordinary authenticated check.
      let timer
      try {
        warm=await Promise.race([probe.pending,new Promise(resolve=>{
          timer=setTimeout(()=>resolve(false),400)
        })])
      } finally { clearTimeout(timer) }
    }
    // Confirmed recording only. The hint carries no audio and can never
    // submit a turn. A missed hint leaves the original /turn path intact.
    const overlap=msg.overlap===1 && msg.flow===1 && msg.multi===true && msg.binary===1 &&
      msg.size>0 && msg.size<=MAX_QUESTION && msg.previous==null &&
      Number.isInteger(msg.id) && msg.id>=0 && msg.id<=0xffffffff
    const hint=overlap ? {upload:msg.id} : {}
    if (warm && overlap) post('/status',key,hint).catch(()=>{})
    const check=warm ? {ready:true} : await post('/status',key,hint)
    if (!check.ready || !msg.size) return {code:check.code,error:check.error,ready:check.ready}
    if (msg.size > MAX_QUESTION || msg.size < 1) return {error:'Clip size'}
    const chat=msg.chat===true && msg.early===true && msg.multi===true && msg.binary===1
    if (msg.previous!=null && (!chat || !conversation || conversation.id!==msg.previous)) return {error:'Chat ended'}
    flight = {id:msg.id,overlap,quickHead:msg.quickHead===1,smooth:msg.smooth===1,joinHead:msg.joinHead===1,flow:msg.flow===1 && msg.binary===1,chat,previous:msg.previous!=null ? conversation.job : null,binary:msg.binary===1,adaptive:msg.adaptive===true, size:msg.size, encoded:4*Math.ceil(msg.size/3), audio:'', offset:0, part:0,
      lean:msg.binary===1 && msg.compact===1 && msg.lean===1, recordKbps:msg.recordKbps,
      queue:[], remote:0, compact:msg.compact===1, stream:msg.stream===true,continuous:msg.stream===true && msg.continuous===true,
      multi:msg.multi===true && msg.early===true,
      early:msg.early===true && msg.binary===1 && msg.growing===true && msg.continuous===true && msg.stream===true,
      growing:msg.stream===true && msg.continuous===true && msg.growing===true}
    renew()
    return flight.binary ? {ready:true,binary:1,...(chat ? {chat:true}:{}),...(flight.lean ? {lean:1} : {}),...(msg.window===2 ? {window:2} : {}),...(flight.early ? {early:true,multi:flight.multi} : {}),...(flight.compact ? {compact:1} : {})} : {ready:true}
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
    if (f.lean && !msg.packedSize) { clear(); return {error:'Clip size'} }
    if (f.binary && !msg.at && msg.packedSize) {
      if (!f.compact || (!f.lean && f.size>32768) || !(msg.packedSize>0 && msg.packedSize<f.size)) {
        clear()
        return {error:'Clip size'}
      }
      f.original=f.size
      f.size=msg.packedSize
      f.encoded=4*Math.ceil(f.size/3)
    }
    if (f.binary && (msg.packedSize || 0)!==(f.original ? f.size : 0)) return {error:'Clip size'}
    if (f.binary && msg.rawLength!==Math.min(msg.limit*3/4,f.size-msg.at*3/4)) {
      clear()
      return {error:'Clip size'}
    }
    f.audio += msg.chunk
    if (f.audio.length > f.encoded) { clear(); return {error:'Clip size'} }
    if (f.audio.length !== f.encoded) return {next:f.audio.length}
    if (f.original) {
      try {
        const data=new Uint8Array(f.size)
        if (decode(f.audio,data,0)!==f.size) throw Error()
        const original=f.lean ? restoreQuestion(data,f.original) : restoreLengths(data)
        if (original.length!==f.original) throw Error()
        f.audio=encode(original)
      } catch (_) {
        clear()
        return {error:'Clip format'}
      }
    }
    const start = Date.now()
    const result = await post('/turn',key,{audio:f.audio,...(f.overlap ? {upload:f.id} : {}),...(f.flow && f.multi ? {flow:1,...(f.quickHead ? {quickHead:true,...(f.smooth ? {smooth:true,...(f.joinHead ? {joinHead:true} : {})} : {})} : {})} : {}),...(f.chat ? {chat:true,previous:f.previous} : {}),...(f.adaptive ? {adaptive:true} : {}),stream:f.stream,continuous:f.continuous,growing:f.growing,...(f.early ? {early:true} : {}),...(f.early && f.multi ? {multi:true} : {})})
    f.audio = ''
    f.job = result.id
    if (f.job && f.chat && result.chat!==true) {
      post('/result',key,{id:f.job,cancel:true}).catch(()=>{})
      return {error:'Update relay'}
    }
    if (f.job && f!==flight) {
      post('/result',key,{id:f.job,cancel:true}).catch(()=>{})
      return {error:'Cancelled'}
    }
    if (f.job) conversation=f.chat ? {id:f.id,job:f.job,until:Date.now()+300000} : null
    // Overlap the first result poll with the upload acknowledgement on BLE.
    if (f.job && f.stream && f===flight) fill(f,key)
    return f.job ? {waiting:true, waitMs:Date.now()-start} : {error:result.error || 'Link phone'}
  }
  if (msg.op === 'get' && f.job && f.offset === msg.at) {
    if (f.binary && msg.part!==f.part) return {error:'Reply order'}
    let waitMs = 0
    if (!f.audio) {
      const start = Date.now()
      if (!f.queue.length) {
        fill(f,key)
        await f.pending
      }
      waitMs=Date.now()-start
      if (f!==flight) return {error:'Cancelled'}
      const result=take(f)
      if (!result) return {error:'Reply order'}
      if (result.error || result.waiting) return result
      if (result.finished===true) {
        saveReceipt(f)
        clear()
        return {finished:true,relayMs:result.relayMs,followUp:result.followUp===true}
      }
      f.more=result.more===true
      f.followUp=!f.more && result.followUp===true
      f.audio = result.audio
      if (f.binary) {
        const padding=f.audio.endsWith('==') ? 2 : f.audio.endsWith('=') ? 1 : 0
        f.rawSize=f.audio.length/4*3-padding
      }
      if (result.seal && !f.early) return {error:'Reply order'}
      f.seal=result.seal
      f.packed=result.packed===true
      f.ms = result.ms
      f.relayMs = result.relayMs
      if (f.more) fill(f,key)
    }
    const chunk = f.audio.slice(f.offset,f.offset+(f.binary ? msg.limit : 2600))
    f.offset += chunk.length
    const response={chunk,total:f.audio.length,ms:f.ms,relayMs:f.relayMs,at:msg.at,waitMs,part:f.part,more:f.more,...(f.followUp ? {followUp:true} : {}),...(f.joined ? {growing:true} : {})}
    if (f.binary) { response.rawSize=f.rawSize; response.packed=f.packed; if(f.seal) response.seal=f.seal }
    if (f.offset === f.audio.length && f === flight) {
      if (!f.more) {
        saveReceipt(f)
        clear()
      }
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
  const motion=msg.motion===true, extra=motion && msg.extra===true
  const source={origin:job.origin,screen:job.screen}
  const fast=!job.background && !motion && msg.quickPreview===true &&
    /^[a-f0-9]{64}$/.test(msg.revision) && !msg.upgrade &&
    freshFile(phoneStorage(),'muse-still-224-'+msg.slot+'.png',262144)
  const note=action=>reportAvatar(key,{origin:job.origin,part:'preview',started:job.started},action)
  const hint=!motion && !job.background && takeHint(phoneStorage(),msg,fast,note)
  const lookup = bounded(post('/avatar',key,motion ? {...source,motion:true,parent:msg.parent,...(extra ? {extra:true} : {})} :
    {...source,revision:msg.revision,theme:true,edge:224,extras:true,outfitInfo:true,
      ...(job.preview || fast ? {preview:true,test:job.test} : {})}),60000)
  // Only one Bluetooth transfer at a time. The HTTP lookup runs throughout
  // the still transfer, even if Zepp takes longer to finish sending it.
  if (hint) {
    lookup.catch(()=>{}) // the lookup may reject before the transfer settles
    const still={origin:job.origin,started:job.started,cachedOnly:true,instant:msg.instant,
      palette:/^[a-f0-9]{12}$/.test(hint.palette) ? hint.palette : ''}
    await transferSheet(key,msg,still,{...hint,edge:224},true)
    if (still.stage==='sent') reportAvatar(key,still,'sent')
    else if (still.stage==='miss') note('previewMiss')
    else {
      reportAvatar(key,still,syncError(still.stage))
      if (!['failed','outboxError'].includes(still.stage)) {job.stage=still.stage;return}
    }
  }
  const response = await lookup
  if (phoneStorage().getItem(KEY)!==key) {job.stage='busy';return}
  if (!motion) job.extra=/^[a-f0-9]{64}$/.test(response.extra) ? response.extra : ''
  if (extra && (!response.extra || !Number.isInteger(response.mask) || response.mask<1 || response.mask>7)) {
    job.stage='pending'; return
  }
  if (motion && (!response.motion || response.edge!==224)) { job.stage='pending'; return }
  if (response.error || flight) { job.stage='busy'; return }
  const revision = response.revision
  if (!/^[a-f0-9]{64}$/.test(revision)) { job.stage='pending'; return }
  job.palette=typeof response.palette==='string' && /^[a-f0-9]{12}$/.test(response.palette) ? response.palette : ''
  job.revision=revision
  if (hint && hint.revision!==revision) {
    if (sameOutfit(hint,response)) {
      job.keepPreview=hint.revision
      note('sameOutfit')
    } else note('newOutfit')
  }
  if (!motion && job.queued===revision) { job.stage='queued'; return }
  if (!job.force && revision===msg.revision) { job.stage='current'; return }
  if (job.only) {
    job.response=response
    if (response.edge!==224 || !/^[a-f0-9]{64}$/.test(response.preview) || response.preview===revision) {
      job.stage='missing'
      return
    }
    return transferSheet(key,msg,job,response,true)
  }
  // The same authenticated lookup supplies both revision IDs. A miss
  // falls straight through to the animation without downloading a still.
  if (fast && !hint && response.edge===224 &&
      (sameOutfit(fast,response) || id64(response.preview) && response.preview!==revision)) {
    job.cachedOnly=true
    try { await transferSheet(key,msg,job,response,true) }
    finally { job.cachedOnly=false }
    if (job.stage==='sent') reportAvatar(key,job,'sent')
    else if (job.stage==='miss') note('previewMiss')
    else {
      reportAvatar(key,job,syncError(job.stage))
      if (job.stage!=='failed') return
    }
    if (flight || phoneStorage().getItem(KEY)!==key) {job.stage='busy';return}
  }
  if (!motion && job.preview && (job.test || revision!==msg.revision) && response.edge===224 &&
      /^[a-f0-9]{64}$/.test(response.preview) && response.preview!==revision) {
    try {
      await transferSheet(key,msg,job,response,true)
    } catch (_) {
      // Download did not enqueue a file. A normal sheet can still succeed.
      if (job.stage!=='download') throw _
    }
    job.delivered=job.stage==='sent'
    if (!['sent','download','failed','size','badPath','convertError'].includes(job.stage)) return
    if (flight || conversation || phoneStorage().getItem(KEY)!==key) {job.stage='busy';return}
  }
  await transferSheet(key,msg,job,response,false)
}

async function transferSheet(key,msg,job,response,preview) {
  const motion=msg.motion===true,extra=motion && msg.extra===true
  const revision=response.revision
  // A same-revision preview has its own file. The matching idle sheet
  // may replace it in that slot without overwriting the displayed image.
  const slot=!motion && !preview && msg.upgrade===revision ? 1-msg.slot : msg.slot
  const edge = response.edge===224 ? 224 : 176
  job.part=preview ? 'preview' : extra ? 'extra' : motion ? 'motion' : 'muse'
  job.percent=job.attempt=undefined
  job.stage='download'
  if (job.note) job.note('download')
  // Separate the two sheet formats and both slots, keeping disk use bounded.
  const name=(preview ? 'muse-still-' : extra ? 'muse-extra-' : motion ? 'muse-motion-' : 'muse-')+edge+'-'+slot+'.png'
  const raw='data://download/source-'+(preview ? 'still-' : extra ? 'extra-' : motion ? 'motion-' : '')+edge+'-'+slot+'.png'
  const target='data://download/'+name
  function download(filePath) {
    return bounded(new Promise((ok,fail)=>{
      const task = network.downloader.downloadFile({
        url:endpoint+'/portrait',filePath,timeout:60000,
        headers:{Authorization:'Bearer '+key,'X-Muse-Origin':job.origin,'X-Muse-Screen':job.screen || 'unknown',
          'X-Muse-Revision':preview ? response.preview : revision,'Cache-Control':'no-cache, no-store'}
      })
      task.onSuccess = ev=>Number(ev.statusCode)===200 ?
        ok(ev.filePath || ev.tempFilePath || filePath) : fail()
      task.onFail = fail
    }),65000)
  }
  const interrupted=()=>flight || (job.background && conversation) || phoneStorage().getItem(KEY)!==key
  const storage=phoneStorage()
  const cacheKey='muse-native-v1-'+name
  const asset=preview ? response.preview : revision
  const deliver=async (path,size,cached)=>{
    if (interrupted()) { job.stage='busy'; return }
    if (job.prepare) { job.stage='cached'; return }
    const params={...(job.background ? {base:job.base} : job.cachedOnly ? {base:msg.revision,quick:1} : {}),...(motion ? {type:extra?'extra':'motion',parent:msg.parent,...(extra ? {mask:response.mask} : {})} : {type:job.part,extra:job.extra}),slot,revision,size,edge,palette:job.palette}
    if (job.instant) params.instant=String(job.instant)
    await sendConverted(key,job,path,params,interrupted,cached)
  }
  // Persist only an exact canonical destination and an authenticated revision.
  // A suspended Side Service can restart without losing this cache index.
  const entry=freshFile(storage,name,preview ? 262144 : 2457600)
  // A 224px still can survive the breathing-to-idle transition. The
  // animation and poses continue to require exact sheet revisions.
  const match=preview && sameOutfit(entry,response)
  if (entry && (entry.asset===asset || match)) {
    if (match && entry.asset!==asset) reportAvatar(key,job,'sameOutfit')
    reportAvatar(key,job,'cacheHit',entry.size)
    try { await deliver(target,entry.size,true) }
    catch (error) {
      if (job.stage!=='outbox') throw error
      job.stage='outboxError'
    }
    if (!['failed','outboxError'].includes(job.stage) || interrupted()) return
    reportAvatar(key,job,'cacheLost')
    if (job.cachedOnly) {
      if (job.stage==='failed') try { storage.setItem(cacheKey,'') } catch (_) {}
      return
    }
  }
  if (job.cachedOnly) { job.stage='miss'; return }
  try { storage.setItem(cacheKey,'') } catch (_) {}
  const filePath=await download(raw)
  if (interrupted()) { job.stage='busy'; return }
  if (typeof image==='undefined' || !image || typeof image.convert!=='function') {
    job.stage='noConverter'
    return
  }
  job.stage='convert'
  if (job.note) job.note('convert')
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
    if (job.note) job.note('download')
    const source=await download(target)
    if (interrupted()) { job.stage='busy'; return }
    destination=source===name || source.endsWith('/'+name) ? source : target
    job.stage='convert'
    if (job.note) job.note('convert')
    try {
      result=await bounded(convert(source),45000)
    } catch (retry) {
      job.stage=retry && retry.message==='Avatar timeout' ? 'convertTimeout' : 'convertError'
      return
    }
  }
  job.stage='metadata'
  if (job.note) job.note('metadata')
  if (interrupted()) { job.stage='busy'; return }
  const path=(result && result.targetFilePath) || destination
  if (typeof path!=='string' || !(path===name || path.endsWith('/'+name))) {
    job.stage='badPath'
    return
  }
  const rawSize=result && (result.options && result.options.size || result.size)
  const size=Number(rawSize) || 0
  if (size<0 || size>(preview ? 262144 : edge===224 ? 2457600 : 1600000)) { job.stage='size'; return }
  let stored=false
  if (path===target) {
    try {
      storage.setItem(cacheKey,JSON.stringify({asset,path,size,at:Date.now(),parent:motion ? msg.parent : revision,
        outfit:preview && id64(response.outfit) ? response.outfit : undefined}))
      stored=true
    } catch (_) {}
  }
  if (job.prepare && !stored) { job.stage='cacheFailed'; return }
  reportAvatar(key,job,'converted',size)
  await deliver(path,size,false)
}

async function sendConverted(key,job,path,params,interrupted,cached) {
  // Retry the same converted bytes only after Zepp releases the file.
  const deadline=Date.now()+600000
  const delays=cached ? [] : job.preview ? [5000,15000] : [5000]
  for (let i=0;;i++) {
    job.attempt=i+1
    reportAvatar(key,job,i ? 'retry' : 'sending',params.size)
    await sendSheet(job,path,params,deadline)
    if (job.preview && job.stage==='transferError') job.stage='listener'
    if (job.stage!=='failed' || i>=delays.length || interrupted() || deadline-Date.now()<delays[i]+10000) return
    job.stage='retry'
    if (job.note) job.note('retry',job.percent)
    await new Promise(resolve=>{
      job.lastProgress=Date.now()
      const timer=setTimeout(resolve,delays[i])
      job.stopStalled=()=>{clearTimeout(timer);job.stage='stalled';resolve()}
    })
    job.stopStalled=null
    if (job.stage==='stalled') return
    if (Date.now()-job.lastProgress>=45000 || Date.now()>=deadline) { job.stage='stalled'; return }
    if (updating!==job || interrupted()) { job.stage='busy'; return }
  }
}

async function sendSheet(job,path,params,deadline) {
  job.percent=undefined
  job.stage='outbox'
  if (job.note) job.note('outbox')
  const outbox = transferFile.getOutbox ? transferFile.getOutbox() : transferFile.outbox
  const file=outbox.enqueueFile(path,{...params})
  if (!file || !file.on) { job.stage='outboxError'; return }
  job.stage='transfer'
  if (job.note) job.note('transfer')
  await new Promise(resolve=>{
    let timer, done=false
    const finish=stage=>{
      if (done) return
      done=true
      job.stopStalled=null
      clearTimeout(timer)
      job.stage=stage
      resolve()
    }
    job.stopStalled=()=>{
      if (done) return
      finish('stalled')
      try { file.cancel() } catch (_) {}
    }
    const reset=()=>{
      job.lastProgress=Date.now()
      clearTimeout(timer)
      timer=setTimeout(job.stopStalled,Math.max(0,Math.min(job.percent==null ? 600000 : 90000,deadline-Date.now())))
    }
    const state=value=>{
      if (value==='transferred') finish('sent')
      if (value==='error') finish('failed')
      if (value==='canceled' || value==='cancelled') finish('cancelled')
    }
    reset()
    try {
      file.on('change',ev=>state(ev && ev.data && ev.data.readyState || file.readyState))
    } catch (_) {
      // Listener setup failed after enqueue. Do not resend an unknown outcome.
      state(file.readyState)
      finish('transferError')
      return
    }
    try {
      file.on('progress',ev=>{
        if (done || !ev || !ev.data) return
        const n=Math.floor(100*ev.data.loadedSize/(params.size || ev.data.fileSize || file.fileSize))
        if (!(n>=0 && n<=100) || n<=job.percent) return
        if (job.note && (job.percent==null || Math.floor(job.percent/10)!==Math.floor(n/10))) job.note('transfer',n)
        job.percent=n
        reset()
      })
    } catch (_) {}
    state(file.readyState)
  })
}
