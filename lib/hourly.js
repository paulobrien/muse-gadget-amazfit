// Reopening the page must never postpone the persistent alarm.
export function schedule(alarm) {
  try {
    const ids=alarm.getAllAlarms()
    if (!Array.isArray(ids)) return 'Sync unavailable'
    if (ids.some(id=>id>0)) return 'Hourly set'
    const id=alarm.set({url:'app-service/hourly',delay:120,store:true,
      repeat_type:alarm.REPEAT_HOUR,repeat_period:1,repeat_duration:1})
    return id>0 ? 'First sync in 2m' : 'Sync unavailable'
  } catch (_) { return 'Sync unavailable' }
}

// The repeated alarm is always created first. Add at most one temporary
// test to this app's schedule and leave the user's other alarms alone.
export function testAlarm(alarm) {
  try {
    const ids=alarm.getAllAlarms()
    if (ids.length>1) return 'Test pending'
    if (ids.length!==1 || alarm.REPEAT_ONCE==null) return 'Test unavailable'
    const id=alarm.set({url:'app-service/hourly',delay:60,store:false,repeat_type:alarm.REPEAT_ONCE})
    return id>0 ? 'Exit now - 60s' : 'Test unavailable'
  } catch (_) { return 'Test unavailable' }
}

// ZML 0.0.50 call() arms a JS timeout even for one-way messages. Reuse
// the app's connected transport and its packet encoder. Listen for this
// app's handshake directly, so no timer or second BLE listener is needed.
export function notifyPhone(wire,msg,mark,isOpen) {
  if (!wire || typeof wire.on!=='function' || typeof wire.sendShake!=='function' ||
      typeof wire.readBin!=='function' || typeof wire.sendJson!=='function') return mark('bridge')
  let active=true
  const release=()=>{
    if (!active) return
    active=false
    try {
      if (wire.off) wire.off('raw',receive)
      else if (wire.removeListener) wire.removeListener('raw',receive)
    } catch (_) {}
  }
  function receive(raw) {
    if (!active) return
    let hello
    try { hello=wire.readBin(raw) } catch (_) { return }
    if (hello.flag!==1 || hello.version!==1 || hello.type!==1 || hello.appId!==wire.appId ||
        hello.port1!==wire.appDevicePort || !hello.port2) return
    release()
    if (isOpen()) return mark('open')
    const savedPort=wire.appSidePort
    try {
      wire.appSidePort=hello.port2
      // Notify (3), JSON (2), no response body (0), as in ZML's call().
      wire.sendJson({json:{jsonrpc:'hmrpcv1',...msg},type:3,contentType:2,dataType:0})
      mark('handed')
    } catch (_) { mark('packet') }
    finally { wire.appSidePort=savedPort }
  }
  try {
    wire.on('raw',receive)
    mark('hello')
    wire.sendShake()
  } catch (_) { release(); mark('startFailed') }
  return release
}

export const marker='muse-wake.json'
export function readJson(fs,path) {
  let data=fs.readFileSync({path,options:{encoding:'utf8'}})
  if (data instanceof ArrayBuffer && data.byteLength<=1024)
    data=String.fromCharCode.apply(null,new Uint8Array(data))
  if (typeof data!=='string' || data.length>1024) throw Error('Invalid metadata')
  return JSON.parse(data)
}

export function snapshot(fs,at) {
  let saved
  try { saved=readJson(fs,'muse-outfit.json') } catch (_) {}
  // Do not guess which slot can be overwritten when metadata is missing.
  const valid=saved && /^[0-9a-f]{64}$/.test(saved.revision) &&
    (saved.slot===0 || saved.slot===1) && !saved.pending && saved.edge===224
  // Only the user-triggered alarm exercises an actual file transfer when
  // the avatar is unchanged. Read the test marker before replacing it.
  let test=false
  try {
    const wake=readJson(fs,marker)
    test=wake.stage==='testing' && at-wake.at>=45000 && at-wake.at<180000
  } catch (_) {}
  return {op:'hourly',at,prefetch:true,stillOnly:true,...(valid ? {preview:true,...(saved.preview ? {upgrade:true} : {}),extras:true,extraRevision:saved.extra && saved.extra.revision || ''} : {}),...(test ? {test:true} : {}),revision:valid ? saved.revision : '',
    slot:valid ? saved.slot : -1,poses:!!(valid && saved.motion &&
      saved.motion.parent===saved.revision && saved.motion.slot===saved.slot)}
}

export function statusLine(local,remote,now) {
  const pick=remote && remote.at && (!local || remote.at>=local.at) ? remote : local
  if (!pick || !Number.isFinite(pick.at) || pick.at<=0) return ''
  const age=Math.max(0,Math.floor((now-pick.at)/60000))
  if (pick.stage==='testing') return now-pick.at<60000 ? 'Test pending' : 'No wake seen'
  if (pick.stage==='pending' && pick.retries>0)
    return 'Pending '+pick.retries+'/4 '+(age<60 ? age+'m' : Math.floor(age/60)+'h')+' ago'
  if (pick.stage==='prepared' || pick.stage==='preparing') {
    const count=Number(pick.count)||0, total=Number(pick.total)||0
    const title=pick.stage==='preparing' ? 'Caching' : count ? 'Cached' : 'Cache failed'
    return title+' '+count+'/'+total+' '+(age<60 ? age+'m' : Math.floor(age/60)+'h')+' ago'
  }
  const labels={noapp:'No app',bridge:'No bridge',open:'App open',ble:'BLE error',
    hello:'No handshake',handed:'Watch sent',packet:'Packet failed',startFailed:'Start failed',woke:'Woke',offline:'Offline',failed:'Send failed',sent:'Sent',received:'Phone',
    lookup:'Lookup',download:'Download',convert:'Convert',metadata:'File info',outbox:'Queue',
    transfer:'Sending',retry:'Retrying',cancelled:'Cancelled',stalled:'Stalled',failedFile:'File failed',lookupError:'Lookup failed',
    convertError:'Convert failed',downloadError:'DL failed',outboxError:'Queue failed',
    current:'Current',busy:'Busy',pending:'Pending',link:'Unlinked',error:'Failed',
    previewSent:'Still sent',previewQueued:'Still queued',missing:'No still',previewCurrent:'Still current',
    poses:'Poses sent',partial:'Idle sent',empty:'No avatar',queued:'Queued'}
  let label=labels[pick.stage]
  if (Number.isFinite(pick.percent)) {
    if (pick.stage==='transfer') label='BLE '+pick.percent+'%'
    if (pick.stage==='failedFile') label='Fail '+pick.percent+'%'
    if (pick.stage==='cancelled') label='Stop '+pick.percent+'%'
  }
  const part={preview:'Still',muse:'Idle',motion:'Poses',extra:'Reacts'}[pick.part]
  if (part && ['transfer','retry','stalled','cancelled','failedFile','outboxError','listener','downloadError','convertError'].includes(pick.stage)) {
    const pct=Number.isFinite(pick.percent) ? ' '+pick.percent+'%' : ''
    const reason={transfer:'send',retry:'retry',failedFile:'fail',stalled:'stall',cancelled:'stop',
      outboxError:'queue',listener:'event',downloadError:'DL',convertError:'convert'}[pick.stage]
    label=part+' '+reason+(pick.attempt ? ' #'+pick.attempt : '')+pct
  }
  return (label || 'Unknown')+' '+(age<60 ? age+'m' : Math.floor(age/60)+'h')+' ago'
}
