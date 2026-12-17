// Keep the last complete sheet across launches. Never replace the currently
// displayed file. Incoming slots alternate so interrupted transfers can retry.
export function watchPortrait(io) {
  const meta='muse-outfit.json'
  let installed, closed=false, next=0, timer
  let active=false, awaiting=false, started=0, attempts=0, generation=0, sentAt=null
  let clearAt=0, awake=false
  const show=label=>{ if (!closed && io.status) io.status(label) }
  function hold(value) {
    if (io.awake && io.idle() && (value || awake)) io.awake(value)
    awake=value
  }
  function finish(label,success=false) {
    generation++
    active=awaiting=false
    sentAt=null
    hold(false)
    if (!success) attempts++
    const delay=success || attempts>=3 ? 900000 : 30000
    if (delay===900000) attempts=0
    next=io.now()+delay
    show(label)
    clearAt=io.now()+10000
  }
  function readMeta() {
    let value=io.read(meta)
    if (value instanceof ArrayBuffer && value.byteLength<=1024) {
      // All metadata fields are ASCII. Support devices returning raw bytes.
      value=String.fromCharCode.apply(null,new Uint8Array(value))
    }
    return JSON.parse(value)
  }
  function save() {
    try {
      io.write(meta,JSON.stringify(installed))
      const check=readMeta()
      return check.revision===installed.revision && check.path===installed.path &&
        check.slot===installed.slot && check.size===installed.size && check.edge===installed.edge && check.palette===installed.palette
    } catch (_) { return false }
  }
  function colours(value) {
    return typeof value==='string' && /^[a-f0-9]{12}$/.test(value) ? value : ''
  }
  function applyPalette() {
    if (io.palette) io.palette(colours(installed.palette))
  }
  function accept(item) {
    if (!item || closed || !/^[0-9a-f]{64}$/.test(item.revision) ||
        (item.slot!==0 && item.slot!==1) || (item.edge!=null && item.edge!==224 && item.edge!==176) ||
        !(item.size>0 && item.size<=(item.edge===224 ? 2457600 : 1600000)) ||
        typeof item.path!=='string' || !/^(?:(?:[a-zA-Z0-9_-]+\/)*|cached-)muse-[01]\.png$/.test(item.path) ||
        !item.path.endsWith('muse-'+item.slot+'.png') || io.size(item.path)!==item.size) return false
    if (io.keep) {
      try { item.path=io.keep(item.path,'cached-muse-'+item.slot+'.png',item.size) } catch (_) {}
      if (io.size(item.path)!==item.size) return false
    }
    return io.display('data://'+item.path,item.edge || 176)
  }
  try {
    const saved=readMeta()
    const original=saved.path
    if (accept(saved)) {
      installed=saved
      applyPalette()
      if (original!==saved.path && !save()) show('Avatar save failed')
    }
  } catch (_) {}
  function arrive(file) {
    const params=file.params || {}
    if (params.type!=='muse' || params.slot===(installed && installed.slot) || closed) return
    for (const name of [file.filePath,file.fileName]) {
      if (!name) continue
      const path=String(name).replace(/^data:\/\//,'')
      // The converter may omit its output size. Require an independent
      // expected length from the transfer, then compare it to the saved file.
      const size=Number(params.size) || Number(file.fileSize)
      const entry={path,slot:params.slot,size,edge:params.edge==null ? 176 : Number(params.edge),revision:params.revision,palette:colours(params.palette)}
      if (!accept(entry)) continue
      installed=entry
      applyPalette()
      finish(save() ? 'Avatar updated' : 'Avatar save failed',true)
      return
    }
    finish('Avatar file error')
  }
  function inbox() {
    if (closed) return
    const file=io.next()
    if (!file) return
    const done=()=>{ try { arrive(file) } catch (_) { finish('Avatar load error') } }
    if (file.readyState==='transferred') done()
    else file.on('change',ev=>{ if (ev.data.readyState==='transferred') done() })
  }
  function report(result) {
    const stage=result && result.stage
    if (stage==='current') {
      const palette=colours(result.palette)
      if (installed && result.revision===installed.revision && palette && palette!==installed.palette) {
        installed.palette=palette
        applyPalette()
        if (!save()) return finish('Avatar save failed',true)
      }
      return finish('',true)
    }
    if (stage==='link') return finish('Link phone first')
    if (stage==='pending') return finish('Avatar pending')
    if (stage==='busy') return finish('Avatar busy')
    if (stage==='checkingError') return finish('Avatar lookup failed')
    if (stage==='downloadError') return finish('Download failed')
    if (stage==='noConverter') return finish('No image converter')
    if (stage==='convertTimeout') return finish('Conversion timed out')
    if (stage==='convertError') return finish('Zepp convert failed')
    if (stage==='metadataError') return finish('Image info failed')
    if (stage==='badPath') return finish('Image path error')
    if (stage==='outboxError') return finish('Phone queue failed')
    if (stage==='transferError') return finish('Watch send failed')
    if (stage==='stalled') return finish('Avatar stalled')
    if (stage==='size') return finish('Avatar too large')
    if (stage==='sent') {
      if (sentAt===null) sentAt=io.now()
      inbox()
      if (active && io.now()-sentAt>=15000) finish('Avatar not received')
      return
    }
    if (stage==='transfer') {
      const n=result.percent
      show(n>=0 && n<=100 ? 'Avatar '+n+'%' : 'Downloading avatar')
    } else if (stage==='checking') show('Checking avatar')
    else if (stage==='download') show('Getting avatar')
    else if (stage==='convert') show('Preparing avatar')
    else finish('Avatar sync failed')
  }
  function check() {
    if (closed || !io.idle()) return
    const now=io.now()
    if (clearAt && now>=clearAt) { show(''); clearAt=0 }
    if (now<next || awaiting) return
    const slot=(installed && installed.slot)===0 ? 1 : 0
    const request=active ? {op:'avatarStatus'} :
      {op:'avatar',slot,revision:(installed && installed.revision) || ''}
    if (!active) {
      started=now
      active=true
      clearAt=0
      show('Checking avatar')
    }
    if (now-started>=780000) return finish('Avatar timed out')
    // Renew the page-only display override in short increments during a sync.
    hold(now-started<240000 && attempts===0)
    const id=++generation
    awaiting=true
    const failed=()=>{ if (!closed && id===generation) finish('Avatar unavailable') }
    try {
      io.request(request).then(result=>{
        if (closed || id!==generation) return
        awaiting=false
        report(result)
      }).catch(failed)
    } catch (_) { failed() }
  }
  try {
    io.listen(inbox)
    try { inbox() } catch (_) {}
    timer=io.every(check,5000)
    if (!installed && io.idle()) hold(true)
  } catch (_) { show('Avatar unavailable') }
  return () => {
    closed=true
    hold(false)
    if (timer!=null) io.cancel(timer)
    try { io.unlisten(inbox) } catch (_) {}
  }
}
