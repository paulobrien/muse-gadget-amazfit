// Keep the last complete sheet across launches. Never replace the currently
// displayed file. Incoming slots alternate so interrupted transfers can retry.
export function watchPortrait(io) {
  const meta='muse-outfit.json'
  let installed, closed=false, next=0, timer
  let active=false, awaiting=false, started=0, attempts=0, generation=0, sentAt=null
  let clearAt=0, awake=false, retryTimer
  function stopRetry() {
    if (retryTimer!=null) io.cancel(retryTimer)
    retryTimer=null
  }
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
        check.slot===installed.slot && check.size===installed.size && check.edge===installed.edge && check.pending===installed.pending &&
        check.palette===installed.palette
    } catch (_) { return false }
  }
  function colours(value) {
    return typeof value==='string' && /^[a-f0-9]{12}$/.test(value) ? value : ''
  }
  function applyPalette() {
    if (io.palette) io.palette(colours(installed.palette))
  }
  function validate(item) {
    if (!/^[0-9a-f]{64}$/.test(item.revision)) return 'Bad avatar ID'
    if (item.slot!==0 && item.slot!==1) return 'Bad avatar slot'
    if (item.edge!==176 && item.edge!==224) return 'Bad frame size'
    if (!(item.size>0 && item.size%1===0)) return 'No file size'
    if (item.size>(item.edge===224 ? 2457600 : 1600000)) return 'Avatar too large'
  }
  function usable(path,slot) {
    if (typeof path!=='string') return false
    const match=/^(?:(?:[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\/)*|cached-)muse-(?:(?:176|224)-)?([01])\.png$/.exec(path)
    return !!match && Number(match[1])===slot
  }
  function display(item) {
    if (io.keep && !item.path.startsWith('cached-')) {
      const cached='cached-'+item.path.slice(item.path.lastIndexOf('/')+1)
      try { item.path=io.keep(item.path,cached,item.size) } catch (_) {}
      if (Number(io.size(item.path))!==item.size) return 'Avatar move failed'
    }
    const result=io.display('data://'+item.path,item.edge)
    if (result===176 || result===224) {
      // Never acknowledge a different sheet as the requested revision.
      if (result!==item.edge) {
        item.pending=true
        item.edge=result
      }
    } else if (result!==true) return typeof result==='string' ? result : 'Avatar display failed'
    installed=item
    applyPalette()
  }
  try {
    const saved=readMeta()
    const original=saved.path, originalEdge=saved.edge
    if (saved.edge==null) saved.edge=176
    if (!validate(saved) && usable(original,saved.slot) && Number(io.size(original))===saved.size) {
      const error=display(saved)
      if (!error && (original!==saved.path || originalEdge!==saved.edge) && !save()) show('Avatar save failed')
    }
  } catch (_) {}
  function arrive(file,progressSize) {
    const params=file.params || {}
    if (params.type!=='muse' || closed) return
    const slot=params.slot==='0' ? 0 : params.slot==='1' ? 1 : params.slot
    if (installed && slot===installed.slot) return
    stopRetry()
    // A completed transfer can precede the directory entry becoming readable.
    // Poll the local file only. Never start a second transfer during this wait.
    generation++
    awaiting=false
    let tries=0
    function inspect() {
      if (closed) return
      try {
        const item={slot,revision:params.revision,edge:params.edge==null ? 176 : Number(params.edge),
          size:Number(params.size) || Number(file.fileSize) || progressSize,palette:colours(params.palette)}
        let problem=validate(item)
        if (!problem) {
          const path=String(file.filePath || '').replace(/^data:\/\//,'')
          const name=String(file.fileName || '').replace(/^data:\/\//,'')
          const joined=path && name ? path.replace(/\/$/,'')+'/'+name : ''
          problem='Avatar path error'
          for (const candidate of [path,joined,name]) {
            if (!usable(candidate,slot)) continue
            const actual=Number(io.size(candidate))
            if (!actual) {
              if (problem==='Avatar path error') problem='File not found'
              continue
            }
            if (actual!==item.size) {
              problem='Size '+Math.ceil(actual/1024)+'/'+Math.ceil(item.size/1024)+'K'
              continue
            }
            item.path=candidate
            stopRetry()
            const error=display(item)
            if (error) return finish(error)
            if (!save()) return finish('Avatar save failed',true)
            if (item.pending) return finish(item.edge===176 ? 'Small avatar' : 'Avatar preview')
            return finish('Avatar updated',true)
          }
        }
        if (++tries>=9 || (problem!=='File not found' && problem!=='No file size' &&
            problem!=='Avatar path error' && !problem.startsWith('Size '))) {
          stopRetry()
          return finish(problem)
        }
        if (retryTimer==null) {
          show('Checking file')
          retryTimer=io.every(inspect,500)
        }
      } catch (_) { stopRetry(); finish('Avatar read failed') }
    }
    inspect()
  }
  function inbox() {
    if (closed) return
    const file=io.next()
    if (!file) return
    let handled=false, progressSize=0
    const done=()=>{
      if (handled || closed) return
      handled=true
      try { arrive(file,progressSize) } catch (_) { finish('Avatar load error') }
    }
    if (file.readyState==='transferred') done()
    else {
      try { file.on('progress',ev=>{ if (ev.data.fileSize>0) progressSize=Number(ev.data.fileSize) }) } catch (_) {}
      file.on('change',ev=>{ if (ev.data.readyState==='transferred') done() })
      if (file.readyState==='transferred') done()
    }
  }
  function report(result) {
    const stage=result && result.stage
    if (stage==='current') {
      const palette=colours(result.palette)
      if (installed && !installed.pending && result.revision===installed.revision && palette && palette!==installed.palette) {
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
    if (closed || retryTimer!=null || !io.idle()) return
    const now=io.now()
    if (clearAt && now>=clearAt) { show(''); clearAt=0 }
    if (now<next || awaiting) return
    const slot=(installed && installed.slot)===0 ? 1 : 0
    const request=active ? {op:'avatarStatus'} :
      {op:'avatar',slot,revision:(installed && !installed.pending && installed.revision) || ''}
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
    stopRetry()
    hold(false)
    if (timer!=null) io.cancel(timer)
    try { io.unlisten(inbox) } catch (_) {}
  }
}
