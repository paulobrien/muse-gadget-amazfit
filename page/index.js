import { VOICE_FILE, partFile } from '../lib/voice'
import { create, id, codec } from '@zos/media'
import { openSync, readSync, writeSync, closeSync, O_RDONLY, O_WRONLY, O_APPEND, renameSync, readdirSync, statSync, rmSync, readFileSync, writeFileSync } from '@zos/fs'
import { setPageBrightTime, resetPageBrightTime, pauseDropWristScreenOff, resetDropWristScreenOff } from '@zos/display'
import { createSession, FILE } from '../lib/session'
import { RETURN_FILE } from '../lib/bridge'
import { BasePage } from '@zeppos/zml/base-page'
import { buildView } from '../lib/view'

function size(path = FILE) {
  try {
    const info = statSync({ path })
    return info ? info.size : 0
  } catch (_) { return 0 }
}

function eraseFile(path) {
  try {
    if (!statSync({ path })) return true
    return rmSync({ path }) === 0 && !statSync({ path })
  } catch (_) { return false }
}

function erase() {
  const original = eraseFile(FILE)
  const reply = eraseReply()
  return eraseFile(RETURN_FILE) && original && reply
}

function eraseReply() {
  const reply = eraseFile(VOICE_FILE)
  let cleaned=true
  // Sweep only our reply files, including any left over from a closed page.
  let names
  try { names=readdirSync({path:'.'}) } catch (_) {}
  const parts=Array.isArray(names) ? names.filter(name=>/^muse-voice-[0-9]+\.opus$/.test(name)) : []
  if (parts.length) {
    for (const path of parts) if (!eraseFile(path)) cleaned=false
  } else if (size(partFile(0))>0 || !Array.isArray(names)) {
    // Some firmware cannot list the data root. Files are written in order.
    let count=0
    while (size(partFile(count))>0) count++
    for (let i=Math.max(9,count)-1;i>=0;i--) if (!eraseFile(partFile(i))) cleaned=false
  }
  return reply && cleaned
}

function awake(active) {
  // These are page-scoped, bounded overrides. Only an avatar drag changes volume.
  try {
    if (active) setPageBrightTime({ brightTime: 16000 })
    else resetPageBrightTime()
  } catch (_) {}
  try {
    if (active) pauseDropWristScreenOff({ duration: 16000 })
    else resetDropWristScreenOff()
  } catch (_) {}
}

import TransferFile from '@zos/ble/TransferFile'
import { watchPortrait } from '../lib/outfit'

let session, render, stopSync
Page(BasePage({
  build() {
    render = buildView(() => session.main(), () => session.remove(), () => session.phone(), () => session.muse(), () => session.testMic(), level => session.volume(level), () => session.toggleAuto())
    session = createSession({
      recorder: () => create(id.RECORDER),
      player: () => create(id.PLAYER),
      opus: codec.OPUS,
      size, erase, eraseReply, awake,
      request: (data, options) => this.request(data, options),
      reportTiming: fields => this.request({op:'timing',...fields},{timeout:3500}).catch(()=>{}),
      preflight: () => this.request({op:'preflight'},{timeout:3000}).catch(()=>{}),
      read: (path = FILE) => readFileSync({ path }),
      peekRecording(position,length) {
        const fd=openSync({path:FILE,flag:O_RDONLY})
        if (fd==null || fd<0) throw Error('Recording unavailable')
        try {
          const buffer=new ArrayBuffer(length)
          const n=readSync({fd,buffer,position,length})
          if (!Number.isInteger(n) || n<0 || n>length) throw Error('Live read failed')
          return new Uint8Array(buffer,0,n)
        } finally { closeSync({fd}) }
      },
      // No explicit offset. Let Zepp advance this descriptor on each read.
      // Close it before returning so neither Stop nor Cancel holds a reader.
      sequentialRecording(limit) {
        const fd=openSync({path:FILE,flag:O_RDONLY})
        if (fd==null || fd<0) throw Error('Recording unavailable')
        try {
          const buffer=new ArrayBuffer(limit)
          let offset=0
          while (offset<limit) {
            const length=Math.min(4096,limit-offset)
            const n=readSync({fd,buffer,position:null,offset,length})
            if (!Number.isInteger(n) || n<0 || n>length) throw Error('Live read failed')
            offset+=n
            if (n<length) break
          }
          return new Uint8Array(buffer,0,offset)
        } finally { closeSync({fd}) }
      },
      readChunk(position,length) {
        const fd=openSync({path:FILE,flag:O_RDONLY})
        if (fd<0) throw Error('Cannot open clip')
        try {
          const buffer=new ArrayBuffer(length)
          if (readSync({fd,buffer,position,length})!==length) throw Error('Short clip')
          return buffer
        } finally { closeSync({fd}) }
      },
      writePart(path,data) {
        if (!eraseFile(path)) throw Error('Cannot replace reply part')
        writeFileSync({path,data})
      },
      writeVoice: data => {
        if (!eraseFile(VOICE_FILE)) throw Error('Cannot replace voice reply')
        writeFileSync({ path: VOICE_FILE, data })
      },
      appendVoice: (data,offset) => {
        if (size(VOICE_FILE)!==offset) throw Error('Reply length changed')
        const fd=openSync({path:VOICE_FILE,flag:O_WRONLY | O_APPEND})
        if (!(fd>=0) || fd==null) throw Error('Reply locked')
        try {
          const length=data.byteLength
          if (writeSync({fd,buffer:data,offset:0,length})!==length) throw Error('Short write')
        } finally { closeSync({fd}) }
      },
      writeReturn: data => {
        if (!eraseFile(RETURN_FILE)) throw Error('Cannot replace previous reply')
        writeFileSync({ path: RETURN_FILE, data })
      },
      now: () => Date.now(),
      every: (fn, ms) => setInterval(fn, ms),
      cancel: timer => clearInterval(timer)
    }, render)
    session.open()
    let inbox, event
    try {
      const files = new TransferFile()
      inbox = files.getInbox ? files.getInbox() : files.inbox
      event = files.getInbox ? 'NEWFILE' : 'newfile'
    } catch (_) { /* Cached artwork still works without a Bluetooth inbox. */ }
    try {
      stopSync = watchPortrait({
        size,now:()=>Date.now(),idle:()=>render.idle,awake,status:render.avatarStatus,
        read:path=>readFileSync({path,options:{encoding:'utf8'}}),
        write:(path,data)=>writeFileSync({path,data,options:{encoding:'utf8'}}),
        keep:(oldPath,newPath,length)=>{
          // Only the inactive slot can be replaced. Avoid loading a full sheet in JS.
          if (oldPath!==newPath && typeof renameSync==='function' && eraseFile(newPath)) {
            renameSync({oldPath,newPath})
            if (size(newPath)===length) return newPath
          }
          return oldPath
        },
        palette:render.palette,
        request:data=>this.request(data,{timeout:5000}),
        every:(fn,ms)=>setInterval(fn,ms),cancel:id=>clearInterval(id),
        listen:fn=>inbox.on(event,fn),unlisten:fn=>inbox.off(event,fn),
        next:()=>inbox.getNextFile(),display:(src,edge)=>render.display(src,edge)
      })
    } catch (_) { render.avatarStatus('Avatar unavailable') }
  },
  onDestroy() {
    if (stopSync) stopSync()
    stopSync=null
    if (session) session.close()
    if (render) render.close()
  }
}))
