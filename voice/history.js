// Private timing history in the existing Room SQLite store. Accept only
// known scalars and bounded numeric handoff rows. Never persist a turn ID, token, transcript, audio or error text.
export const avatarClientActions=['converted','cacheHit','cacheLost','cached','cacheFailed','queued','sent','failed','stalled',
  'cancelled','listener','outboxError','transferError','downloadError','convertError','retry','sending',
  'missing','installed','kept','rejected','failedFile','error','instant','noHint','hintExpired','baseChanged',
  'slotChanged','fileMissing','fileChanged','noBaseline','hintInvalid','hintSaved','hintFailed','sameOutfit',
  'newOutfit','sameOnWatch','waitIdle','waitMotion','waitExtra','lastKnown','cooldown','previewMiss',
  'timerSet','timerFired','timerExpired','timerCancelled']
const DAY=86400000
const DAYS=30, LIMIT=500
const durations=['clipMs','replyMs','lookupMs','controlMs','transportMs','connectMs',
  'setupMs','sendMs','afterSendMs','firstAudioMs','receivingMs','tailMs','cleanupMs',
  'disconnectMs','voiceMs','decodeMs','encodeMs','engineMs','incomingSpanMs',
  'maxGapMs','maxShortfallMs','totalShortfallMs','gapAfterMs','maxHoldMs',
  'maxQueueGapMs','maxSinkGapMs','maxWriteMs','maxEmitMs','maxLoopLagMs']
const valid=(value,max=DAY)=>Number.isFinite(value) && value>=0 && value<=max
function copyMs(row,source,fields) {
  for (const field of fields) {
    const n=source?.[field]
    if (valid(n)) row[field]=Math.round(n)
  }
}

export class TurnHistory {
  constructor(store) {
    this.store=store
    this.sql=store.sql
    this.sql.exec('CREATE TABLE IF NOT EXISTS avatar_events (seq INTEGER PRIMARY KEY AUTOINCREMENT, minute INTEGER NOT NULL, event TEXT NOT NULL)')
    this.sql.exec(`CREATE TABLE IF NOT EXISTS turn_metrics (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, minute INTEGER NOT NULL,
      outcome TEXT NOT NULL, relay TEXT NOT NULL, watch TEXT)`)
  }
  // Fixed labels and bounded integers only, never raw headers, paths or revisions.
  avatar(origin,screen,part,action,details={},now=Date.now()) {
    const pick=(v,allowed)=>allowed.includes(v) ? v : 'unknown'
    const event={
      origin:pick(origin,['hourly','test','foreground']),
      screen:pick(screen,['on','off']),
      part:pick(part,['preview','muse','motion','extra']),
      action:pick(action,['lookup','ready','current','pending','busy','download','expired','previewReady',
        ...avatarClientActions])
    }
    for (const [k,max] of [['bytes',2500000],['percent',100],['attempt',3],['elapsedMs',1800000]]) {
      const n=details[k]
      if (Number.isInteger(n) && valid(n,max)) event[k]=n
    }
    if (['timerSet','timerFired','timerExpired','timerCancelled'].includes(event.action)) {
      if ([60000,180000,300000,600000].includes(details.dueMs)) event.dueMs=details.dueMs
      if (Number.isInteger(details.lateMs) && valid(details.lateMs,1800000)) event.lateMs=details.lateMs
      if (Number.isInteger(details.skipped) && valid(details.skipped,4)) event.skipped=details.skipped
    }
    this.sql.exec('INSERT INTO avatar_events(minute,event) VALUES (?,?)',Math.floor(now/60000),JSON.stringify(event))
    this.pruneAvatars(now)
  }
  pruneAvatars(now) {
    this.sql.exec('DELETE FROM avatar_events WHERE minute <= ?',Math.floor((now-DAYS*DAY)/60000))
    this.sql.exec('DELETE FROM avatar_events WHERE seq <= (SELECT seq FROM avatar_events ORDER BY seq DESC LIMIT 1 OFFSET ?)',LIMIT)
  }
  avatars(now=Date.now()) {
    this.pruneAvatars(now)
    const rows=this.sql.exec('SELECT minute,event FROM avatar_events ORDER BY seq DESC LIMIT ?',LIMIT).toArray()
    return {days:DAYS,limit:LIMIT,events:rows.map(row=>({minute:row.minute,...JSON.parse(row.event)}))}
  }
  prune(now=Date.now()) {
    this.pruneAvatars(now)
    this.sql.exec('DELETE FROM turn_metrics WHERE minute <= ?',Math.floor((now-DAYS*DAY)/60000))
    this.sql.exec('DELETE FROM turn_metrics WHERE seq <= (SELECT seq FROM turn_metrics ORDER BY seq DESC LIMIT 1 OFFSET ?)',LIMIT)
  }
  async schedule() {
    const [row]=this.sql.exec('SELECT MIN(minute) AS oldest FROM (SELECT MIN(minute) AS minute FROM turn_metrics UNION ALL SELECT MIN(minute) FROM avatar_events)').toArray()
    if (row.oldest==null) return
    const due=row.oldest*60000+DAYS*DAY
    const set=await this.store.getAlarm()
    if (set===null || set>due) await this.store.setAlarm(due)
  }
  record(job,last,now=Date.now()) {
    const relay={}
    copyMs(relay,last,['firstClipMs','relayMs'])
    if (relay.relayMs==null && valid(now-job.startedAt)) relay.relayMs=now-job.startedAt
    const t=last?.timings
    copyMs(relay,t,durations)
    if ([10,14,16,18].includes(t?.replyKbps)) relay.replyKbps=t.replyKbps
    for (const field of ['flow','lookupReused','mediaReused','controlReused','endAck','drained','settled','limited']) {
      if (typeof t?.[field]==='boolean') relay[field]=t[field]
    }
    for (const field of ['speed','parts','inputFrames','sentFrames','responses','responseSplits','audioChunks','gapNewResponse']) {
      if (Number.isInteger(t?.[field]) && valid(t[field],5000000)) relay[field]=t[field]
    }
    const outcome=job.cancelled?'cancelled':(job.result?.audio || job.result?.finished===true)?'reply':'failed'
    if (job.stream && job.progress) {
      relay.fast=job.early===true
      copyMs(relay,job.progress,['headMs','firstBatchMs','headReadyMs','secondMs','secondReadyMs'])
      if (outcome!=='reply') {
        // The final engine envelope may never arrive. Do not retain audio,
        // job identifiers, exceptions or arbitrary request fields.
        copyMs(relay,job.progress,['firstClipMs','lastClipMs','lastPollMs','lastReturnMs',
          'publishedMs','returnedMs','cancelMs'])
        for (const key of ['publishedParts','polls','emptyPolls']) {
          const n=job.progress[key]
          if (Number.isInteger(n) && valid(n,5000000)) relay[key]=n
        }
        if (Number.isInteger(job.next) && valid(job.next,5000000)) relay.returnedParts=job.next
      }
    }
    const [row]=this.sql.exec('INSERT INTO turn_metrics(minute,outcome,relay) VALUES (?,?,?) RETURNING seq',
      Math.floor(now/60000),outcome,JSON.stringify(relay)).toArray()
    this.prune(now)
    return row.seq
  }
  attach(seq,body,servedMs) {
    if (!valid(body.totalMs) || !valid(body.startMs,60000)) return false
    const watch={}
    copyMs(watch,body,['totalMs','startMs','uploadMs','firstDataMs'])
    if (valid(body.audibleMs) && body.audibleMs<=body.totalMs) watch.audibleMs=Math.round(body.audibleMs)
    if (valid(servedMs)) watch.servedMs=servedMs
    if (body.rx && Number.isInteger(body.rx.batches) && valid(body.rx.batches,100000)) {
      watch.rx={batches:body.rx.batches}
      copyMs(watch.rx,body.rx,['linkMs','linkWaitMs','phoneWaitMs','maxPhoneWaitMs',
        'maxTransferMs','firstVerifiedMs','secondVerifiedMs'])
    }
    // Full recording bitrate, then the trimmed question before and after
    // Bluetooth packing. Only store a complete set of bounded numbers.
    const {recordKbps,questionBytes,uploadBytes}=body
    if (valid(recordKbps,512) && recordKbps>0 &&
        Number.isInteger(questionBytes) && questionBytes>=10 && questionBytes<=288*1024 &&
        Number.isInteger(uploadBytes) && uploadBytes>=3 && uploadBytes<questionBytes) {
      watch.recordKbps=Math.round(recordKbps*100)/100
      watch.questionBytes=questionBytes
      watch.uploadBytes=uploadBytes
    }
    for (const field of ['up','down']) {
      if (valid(body[field],10000)) watch[field]=Math.round(body[field]*100)/100
    }
    const written=this.sql.exec('UPDATE turn_metrics SET watch=? WHERE seq=? AND watch IS NULL RETURNING seq',
      JSON.stringify(watch),seq).toArray()
    return written.length===1
  }
  playback(seq,sample) {
    const {files,joined,switches,partial,edges}=sample
    if (![files,joined,switches].every(n=>Number.isInteger(n) && valid(n,100000)) ||
        files<2 || ![0,1].includes(partial) || joined+switches+1>files ||
        (!partial && joined+switches+1!==files) ||
        !Array.isArray(edges) || edges.length!==Math.min(switches,6) ||
        !edges.every(row=>Array.isArray(row) && row.length===5 &&
          row.every(n=>Number.isInteger(n) && valid(n)) && row[4]<=1)) return false
    const playback={files,joined,switches,partial,edges}
    copyMs(playback,sample,['reserveMs','maxGapMs','maxWaitMs','maxSwitchMs','totalWaitMs','totalSwitchMs'])
    const [row]=this.sql.exec('SELECT relay FROM turn_metrics WHERE seq=?',seq).toArray()
    if (!row) return false
    const relay=JSON.parse(row.relay)
    if (relay.playback) return false
    this.sql.exec('UPDATE turn_metrics SET relay=? WHERE seq=?',JSON.stringify({...relay,playback}),seq)
    return true
  }
  list(now=Date.now()) {
    this.prune(now)
    const rows=this.sql.exec('SELECT minute,outcome,relay,watch FROM turn_metrics ORDER BY seq DESC LIMIT ?',LIMIT).toArray()
    return {days:DAYS,limit:LIMIT,turns:rows.map(r=>({
      minute:r.minute,outcome:r.outcome,...JSON.parse(r.relay),...(r.watch?JSON.parse(r.watch):{})
    }))}
  }
}
