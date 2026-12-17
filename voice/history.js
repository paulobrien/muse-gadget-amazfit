// Private timing history in the existing Room SQLite store. Accept only
// known scalars. Never persist a turn ID, token, transcript, audio or error text.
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
    this.sql.exec(`CREATE TABLE IF NOT EXISTS turn_metrics (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, minute INTEGER NOT NULL,
      outcome TEXT NOT NULL, relay TEXT NOT NULL, watch TEXT)`)
  }
  prune(now=Date.now()) {
    this.sql.exec('DELETE FROM turn_metrics WHERE minute <= ?',Math.floor((now-DAYS*DAY)/60000))
    this.sql.exec('DELETE FROM turn_metrics WHERE seq <= (SELECT seq FROM turn_metrics ORDER BY seq DESC LIMIT 1 OFFSET ?)',LIMIT)
  }
  async schedule() {
    const [row]=this.sql.exec('SELECT MIN(minute) AS oldest FROM turn_metrics').toArray()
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
    for (const field of ['controlReused','endAck','drained','settled','limited']) {
      if (typeof t?.[field]==='boolean') relay[field]=t[field]
    }
    for (const field of ['speed','parts','inputFrames','sentFrames','responses','audioChunks','gapNewResponse']) {
      if (Number.isInteger(t?.[field]) && valid(t[field],5000000)) relay[field]=t[field]
    }
    const outcome=job.cancelled?'cancelled':job.result?.audio?'reply':'failed'
    if (job.stream && job.progress) {
      relay.fast=job.early===true
      copyMs(relay,job.progress,['headMs'])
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
  list(now=Date.now()) {
    this.prune(now)
    const rows=this.sql.exec('SELECT minute,outcome,relay,watch FROM turn_metrics ORDER BY seq DESC LIMIT ?',LIMIT).toArray()
    return {days:DAYS,limit:LIMIT,turns:rows.map(r=>({
      minute:r.minute,outcome:r.outcome,...JSON.parse(r.relay),...(r.watch?JSON.parse(r.watch):{})
    }))}
  }
}
