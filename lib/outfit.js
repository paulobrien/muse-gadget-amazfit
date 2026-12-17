// Keep the last complete sheet across launches. Never replace the currently
// displayed file. Incoming slots alternate so interrupted transfers can retry.
export function watchPortrait(io) {
  const meta='muse-outfit.json'
  let installed, closed=false, next=0, timer
  function accept(item) {
    if (!item || closed || !/^[0-9a-f]{64}$/.test(item.revision) ||
        (item.slot!==0 && item.slot!==1) || !(item.size>0 && item.size<=1600000) ||
        typeof item.path!=='string' || !/^(?:[a-zA-Z0-9_-]+\/)*muse-[01]\.png$/.test(item.path) ||
        !item.path.endsWith('muse-'+item.slot+'.png') || io.size(item.path)!==item.size) return false
    return io.display('data://'+item.path)
  }
  try {
    const saved = JSON.parse(io.read(meta))
    if (accept(saved)) installed=saved
  } catch (_) {}
  function arrive(file) {
    const params=file.params || {}
    if (params.type!=='muse' || params.slot===(installed && installed.slot) || closed) return
    const path=String(file.filePath || file.fileName || '').replace(/^data:\/\//,'')
    const entry={path,slot:params.slot,size:params.size,revision:params.revision}
    if (!accept(entry)) return
    installed=entry
    io.write(meta,JSON.stringify(entry))
  }
  function inbox() {
    if (closed) return
    const file=io.next()
    if (!file) return
    const done=()=>{ try { arrive(file) } catch (_) {} }
    if (file.readyState==='transferred') done()
    else file.on('change',ev=>{ if (ev.data.readyState==='transferred') done() })
  }
  function check() {
    if (closed || !io.idle() || io.now()<next) return
    next=io.now()+15*60*1000
    const slot=(installed && installed.slot)===0 ? 1 : 0
    try { io.request({op:'avatar',slot,revision:(installed && installed.revision) || ''}).catch(()=>{}) } catch (_) {}
  }
  try {
    io.listen(inbox)
    inbox()
    timer=io.every(check,5000)
  } catch (_) {}
  return () => {
    closed=true
    if (timer!=null) io.cancel(timer)
    try { io.unlisten(inbox) } catch (_) {}
  }
}
