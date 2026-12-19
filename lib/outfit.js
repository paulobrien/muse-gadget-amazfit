// Keep the last complete sheet across launches. Never replace the currently
// displayed file. Incoming slots alternate so interrupted transfers can retry.
export function watchPortrait(io) {
  const meta='muse-outfit.json'
  let wantExtra=false, extraId='', wantMotion=false, installed, closed=false, next=0, timer
  let instant=0, tentative='', confirmed=''
  // A speculative still is only a display change. Keep the last complete
  // animation, its palette and its pose files as the durable baseline.
  function restore() {
    if (!tentative) return
    tentative=''
    try {
      io.display('data://'+installed.path,installed.edge,false)
      if (installed.motion) io.motion('data://'+installed.motion.path)
      if (installed.extra) io.extra('data://'+installed.extra.path,installed.extra.mask)
      applyPalette()
    } catch (_) {}
  }
  let following=false, active=false, awaiting=false, started=0, attempts=0, generation=0, sentAt=null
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
    instant=0
    restore()
    generation++
    following=active=awaiting=false
    sentAt=null
    hold(false)
    if (!success) attempts++
    const delay=success || attempts>=3 ? 900000 : 30000
    if (delay===900000) attempts=0
    const valid=installed && !installed.preview && installed.edge===224 && !installed.pending
    const missing=extraId && (!installed || !installed.extra || installed.extra.revision!==extraId)
    const primary=success && !wantMotion && !wantExtra
    wantExtra=!!(valid && io.extra && missing && !wantExtra &&
      (primary && (!io.motion || installed.motion) || wantMotion && (success || label==='Avatar pending')))
    wantMotion=!!(primary && io.motion && valid && !installed.motion)
    next=io.now()+((wantMotion || wantExtra) ? 5000 : delay)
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
        check.preview===installed.preview && check.slot===installed.slot && check.size===installed.size && check.edge===installed.edge && check.pending===installed.pending &&
        check.palette===installed.palette && (!installed.extra || (check.extra && check.extra.revision===installed.extra.revision)) &&
        (!installed.motion || (check.motion && check.motion.revision===installed.motion.revision))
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
    if (item.preview && (item.edge!==224 || item.size>262144)) return 'Invalid preview'
    if (item.edge!==176 && item.edge!==224) return 'Bad frame size'
    if (!(item.size>0 && item.size%1===0)) return 'No file size'
    if (item.size>(item.edge===224 ? 2457600 : 1600000)) return 'Avatar too large'
  }
  function usable(path,slot,motion=false,extra=false,preview=false) {
    if (preview) {
      if (typeof path!=='string' || !/(^|\/|cached-)muse-still-224-[01]\.png$/.test(path)) return false
      path=path.replace(/muse-still-224-([01])\.png$/,'muse-224-$1.png')
    }
    if (extra) {
      if (typeof path!=='string' || !/(^|\/|cached-)muse-extra-224-[01]\.png$/.test(path)) return false
      path=path.replace(/muse-extra-224-([01])\.png$/,'muse-motion-224-$1.png')
    }
    if (motion) {
      if (typeof path!=='string' || !/(^|\/|cached-)muse-motion-224-[01]\.png$/.test(path)) return false
      path=path.replace(/muse-motion-224-([01])\.png$/,'muse-224-$1.png')
    }
    if (typeof path!=='string') return false
    const match=/^(?:(?:[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\/)*|cached-)muse-(?:(?:176|224)-)?([01])\.png$/.exec(path)
    return !!match && Number(match[1])===slot
  }
  function display(item,motion=false,extra=false,temporary=false) {
    if (io.keep && !item.path.startsWith('cached-')) {
      const cached='cached-'+item.path.slice(item.path.lastIndexOf('/')+1)
      try { item.path=io.keep(item.path,cached,item.size) } catch (_) {}
      if (Number(io.size(item.path))!==item.size) return 'Avatar move failed'
    }
    if (motion) {
      if (item.edge!==224) return 'Animation error'
      if (extra) {
        if (!io.extra || io.extra('data://'+item.path,item.mask)!==true) return 'Pose error'
        installed.extra=item
      } else {
        if (io.motion('data://'+item.path)!==true) return 'Animation error'
        installed.motion=item
      }
      item.parent=installed.revision
      return
    }
    const result=io.display('data://'+item.path,item.edge,!!item.preview)
    if (result===176 || result===224) {
      // Never acknowledge a different sheet as the requested revision.
      if (result!==item.edge) {
        item.pending=true
        item.edge=result
      }
    } else if (result!==true) return typeof result==='string' ? result : 'Avatar display failed'
    if (temporary) {
      tentative=item.revision
      if (io.palette) io.palette(colours(item.palette))
      return
    }
    tentative=''
    installed=item
    applyPalette()
  }
  try {
    const saved=readMeta()
    const original=saved.path, originalEdge=saved.edge
    if (saved.edge==null) saved.edge=176
    if (!validate(saved) && usable(original,saved.slot,false,false,saved.preview) && Number(io.size(original))===saved.size) {
      const motion=saved.motion, extra=saved.extra
      delete saved.motion
      delete saved.extra
      const error=display(saved)
      if (!error && !saved.preview && !saved.pending && saved.edge===224 && io.motion && motion &&
          motion.parent===saved.revision && motion.slot===saved.slot && !validate(motion) &&
          usable(motion.path,motion.slot,true) && Number(io.size(motion.path))===motion.size) display(motion,true)
      if (!error && !saved.preview && !saved.pending && saved.edge===224 && io.extra && extra &&
          extra.parent===saved.revision && extra.slot===saved.slot && !validate(extra) &&
          usable(extra.path,extra.slot,true,true) && Number(io.size(extra.path))===extra.size) display(extra,true,true)
      if (!error && (original!==saved.path || originalEdge!==saved.edge) && !save()) show('Avatar save failed')
    }
  } catch (_) {}
  function arrive(file,progressSize) {
    const params=file.params || {}
    const preview=params.type==='preview'
    const extra=params.type==='extra', motion=extra || params.type==='motion'
    if ((!preview && !motion && params.type!=='muse') || closed) return
    const receipt=action=>{
      try { if (io.receipt) io.receipt(params.type,action) } catch (_) {}
    }
    const temporary=preview && params.instant!=null
    if (temporary && (!active || !instant || Number(params.instant)!==instant || tentative ||
        (confirmed && params.revision!==confirmed) ||
        !installed || installed.preview || installed.pending)) return receipt('rejected')
    const slot=params.slot==='0' ? 0 : params.slot==='1' ? 1 : params.slot
    if (motion) {
      if (extra && (!io.extra || !(Number(params.mask)>=1 && Number(params.mask)<=7))) return
      if (!io.motion || !installed || installed.preview || (extra ? installed.extra && installed.extra.revision===params.revision : installed.motion) || installed.pending || installed.edge!==224 ||
          slot!==installed.slot || params.parent!==installed.revision) return
    } else {
      // A preview uses a different file from the full sheet. Only upgrade
      // in place when both refer to exactly the same authenticated revision.
      const upgrade=installed && installed.preview && !preview && installed.revision===params.revision
      if (preview && installed && installed.revision===params.revision) return receipt('kept')
      if (preview && (!installed || !params.base)) return receipt('rejected')
      if (!upgrade && params.base && (!installed || installed.revision!==params.base)) return receipt('rejected')
      if (!upgrade && installed && slot===installed.slot) return receipt('rejected')
    }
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
        if (preview) item.preview=true
        let problem=validate(item)
        if (!problem) {
          const path=String(file.filePath || '').replace(/^data:\/\//,'')
          const name=String(file.fileName || '').replace(/^data:\/\//,'')
          const joined=path && name ? path.replace(/\/$/,'')+'/'+name : ''
          problem='Avatar path error'
          for (const candidate of [path,joined,name]) {
            if (!usable(candidate,slot,motion,extra,preview)) continue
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
            if (extra) item.mask=Number(params.mask)
            const error=display(item,motion,extra,temporary)
            if (temporary) {
              receipt(error?'rejected':'installed')
              show(error || 'Outfit preview')
              return
            }
            if (!motion && !error) {
              wantExtra=wantMotion=false
              extraId=/^[a-f0-9]{64}$/.test(params.extra) ? params.extra : ''
            }
            if (motion && !extra) wantMotion=true
            if (extra) wantExtra=true
            if (error) { receipt('rejected'); return finish(error) }
            if (!save()) { receipt('rejected'); return finish('Avatar save failed',true) }
            receipt(item.pending?'rejected':'installed')
            if (preview) {
              if (Number(params.quick)===1 && active) {
                // The phone is already sending idle in this request. Keep
                // polling it without cancelling or starting another job.
                sentAt=null
                clearAt=0
                show('Outfit preview')
                return
              }
              finish('Outfit preview',true)
              next=io.now()+4500
              return
            }
            if (motion) return finish(extra ? 'Reactions ready' : 'Animations ready',true)
            if (item.pending) return finish(item.edge===176 ? 'Small avatar' : 'Avatar preview')
            return finish('Avatar updated',true)
          }
        }
        if (++tries>=9 || (problem!=='File not found' && problem!=='No file size' &&
            problem!=='Avatar path error' && !problem.startsWith('Size '))) {
          stopRetry()
          receipt('rejected')
          return finish(problem)
        }
        if (retryTimer==null) {
          show('Checking file')
          retryTimer=io.every(inspect,500)
        }
      } catch (_) { stopRetry(); receipt('rejected'); finish('Avatar read failed') }
    }
    inspect()
  }
  function inbox() {
    if (closed) return
    const file=io.next()
    if (!file) return false
    // A failed inbox entry may precede a successful retry for the same slot.
    if (['error','canceled','cancelled'].includes(file.readyState)) return true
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
    return handled && retryTimer==null
  }
  // A background update can leave both completed sheets in the inbox.
  // Inspect the idle file before the matching motion file. Bound each pass.
  function drain() {
    for (let i=0;i<4 && retryTimer==null;i++) if (!inbox()) break
  }
  function report(result) {
    const stage=result && result.stage
    if (instant && result && result.revision) {
      // A later Cloudflare result wins, including a change back to the
      // saved outfit. Ignore a late preview from this request afterwards.
      // A verified outfit may have graduated from a breathing sheet to
      // the full animation while the page was closed.
      confirmed=result.keepPreview || result.revision
      if (tentative && confirmed!==tentative) restore()
    }
    if (stage==='background') {
      // Poll again on the next five-second tick. A background transfer can
      // complete while the watch is reopening and the inbox arrives later.
      active=false
      following=true
      next=io.now()+4500
      show(result.percent>=0 ? 'Avatar '+result.percent+'%' : 'Syncing avatar')
      return
    }
    if (stage==='current') {
      extraId=/^[a-f0-9]{64}$/.test(result.extra) ? result.extra : ''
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
    if (stage==='retry') { show('Retrying avatar'); return }
    if (stage==='cancelled') return finish('Send cancelled')
    if (stage==='transferError' || stage==='failed') return finish(
      wantExtra ? 'Reactions failed' : wantMotion ? 'Poses failed' : 'Idle send failed')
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
    try { drain() } catch (_) {}
    if (retryTimer!=null || now<next || awaiting) return
    const slot=(installed && installed.slot)===0 ? 1 : 0
    if (!active) {
      confirmed=''
      instant=io.quick && !wantMotion && !wantExtra && installed &&
        !installed.pending && !installed.preview ? now : 0
    }
    const request=active ? {op:'avatarStatus'} :
      wantMotion || wantExtra ? {op:'avatar',motion:true,...(wantExtra ? {extra:true} : {}),parent:installed.revision,revision:'',slot:installed.slot} :
      {op:'avatar',slot,...(io.quick && installed && !installed.pending && !installed.preview ? {quickPreview:true,instant} : {}),
        ...(installed && installed.preview ? {upgrade:installed.revision} : {}),revision:(installed && !installed.preview && !installed.pending && installed.revision) || ''}
    if (!active) {
      if (!following) started=now
      following=false
      active=true
      clearAt=0
      show(wantExtra ? 'Checking reactions' : wantMotion ? 'Checking poses' : 'Checking avatar')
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
    io.listen(drain)
    try { drain() } catch (_) {}
    timer=io.every(check,5000)
    if (io.quick && installed && io.idle()) {
      if (installed.preview) next=0
      check()
    }
    if (!installed && io.idle()) hold(true)
  } catch (_) { show('Avatar unavailable') }
  return () => {
    closed=true
    stopRetry()
    hold(false)
    if (timer!=null) io.cancel(timer)
    try { io.unlisten(drain) } catch (_) {}
  }
}
