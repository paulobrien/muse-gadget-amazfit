import { VOICE_FILE } from '../lib/voice'
import { create, id, codec } from '@zos/media'
import { openSync, readSync, closeSync, O_RDONLY, statSync, rmSync, readFileSync, writeFileSync } from '@zos/fs'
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
  const reply = eraseFile(VOICE_FILE)
  return eraseFile(RETURN_FILE) && original && reply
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
    render = buildView(() => session.main(), () => session.remove(), () => session.phone(), () => session.muse(), () => session.testMic(), level => session.volume(level))
    session = createSession({
      recorder: () => create(id.RECORDER),
      player: () => create(id.PLAYER),
      opus: codec.OPUS,
      size, erase, awake,
      request: (data, options) => this.request(data, options),
      read: (path = FILE) => readFileSync({ path }),
      readChunk(position,length) {
        const fd=openSync({path:FILE,flag:O_RDONLY})
        if (fd<0) throw Error('Cannot open clip')
        try {
          const buffer=new ArrayBuffer(length)
          if (readSync({fd,buffer,position,length})!==length) throw Error('Short clip')
          return buffer
        } finally { closeSync({fd}) }
      },
      writeVoice: data => {
        if (!eraseFile(VOICE_FILE)) throw Error('Cannot replace voice reply')
        writeFileSync({ path: VOICE_FILE, data })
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
    try {
      const files = new TransferFile()
      const inbox = files.getInbox ? files.getInbox() : files.inbox
      const event = files.getInbox ? 'NEWFILE' : 'newfile'
      stopSync = watchPortrait({
        size,now:()=>Date.now(),idle:()=>render.idle,awake,status:render.avatarStatus,
        read:path=>readFileSync({path,encoding:'utf8'}),
        write:(path,data)=>writeFileSync({path,data,encoding:'utf8'}),
        request:data=>this.request(data,{timeout:5000}),
        every:(fn,ms)=>setInterval(fn,ms),cancel:id=>clearInterval(id),
        listen:fn=>inbox.on(event,fn),unlisten:fn=>inbox.off(event,fn),
        next:()=>inbox.getNextFile(),display:src=>render.display(src)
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
