import { VOICE_FILE, partFile } from '../lib/voice'
import { create, id, codec } from '@zos/media'
import { Vibrator, VIBRATOR_SCENE_SHORT_LIGHT } from '@zos/sensor'
import { openSync, readSync, writeSync, closeSync, O_RDONLY, O_WRONLY, O_APPEND, renameSync, readdirSync, statSync, rmSync, readFileSync, writeFileSync } from '@zos/fs'
import { setPageBrightTime, resetPageBrightTime, pauseDropWristScreenOff, resetDropWristScreenOff } from '@zos/display'
import { createSession, FILE, PLAY_FILE, NEXT_FILE } from '../lib/session'
import { RETURN_FILE } from '../lib/bridge'
import { replace } from '@zos/router'
import { BasePage } from '@zeppos/zml/base-page'
import { buildView, activeVoice } from '../lib/view'

function size(path = FILE) {
  try {
    const info = statSync({ path })
    return info ? info.size : 0
  } catch (_) { return 0 }
}

// One watch-local setting. Leave it alone when clearing a recording or reply.
const CHAT_PREF='muse-chat.bin'
function readChat() {
  if (size(CHAT_PREF)!==1) return undefined
  const value=new Uint8Array(readFileSync({path:CHAT_PREF}))[0]
  return value===1 ? true : value===0 ? false : undefined
}
function saveChat(enabled) {
  writeFileSync({path:CHAT_PREF,data:new Uint8Array([enabled ? 1 : 0]).buffer})
  return readChat()===enabled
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
  const scratch = eraseFile(PLAY_FILE)
  const next = eraseFile(NEXT_FILE)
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
  return scratch && next && reply && cleaned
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
import * as alarm from '@zos/alarm'
import { marker, readJson, schedule, statusLine, testAlarm } from '../lib/hourly'
import { watchPortrait } from '../lib/outfit'

let session, render, stopSync
Page(BasePage({
  build() {
    render = buildView(() => session.main(), () => session.remove(), () => session.phone(), () => session.muse(), () => session.speakAgain(), level => session.volume(level), () => session.toggleChat())
    let vibrator
    session = createSession({
      prompt() {
        if (!vibrator) vibrator=new Vibrator()
        vibrator.start({mode:VIBRATOR_SCENE_SHORT_LIGHT})
      },
      recorder: () => create(id.RECORDER),
      player: () => create(id.PLAYER),
      opus: codec.OPUS, activeVoice,
      size, erase, eraseReply, awake, readChat, saveChat,
      request: (data, options) => this.request(data, options),
      checkLink: activeVoice ? () => this.request({op:'setup',begin:false},{timeout:8000}) : null,
      showSetup: () => replace({url:'page/setup'}),
      reportTiming: fields => this.request({op:'timing',...fields},{timeout:3500}).catch(()=>{}),
      preflight: () => this.request({op:'preflight',flow:1},{timeout:3000}).catch(()=>{}),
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
      writePart(path,data) {
        if (!eraseFile(path)) throw Error('Cannot replace reply part')
        writeFileSync({path,data})
      },
      writeVoice: data => {
        if (!eraseFile(VOICE_FILE)) throw Error('Cannot replace voice reply')
        writeFileSync({ path: VOICE_FILE, data })
      },
      appendVoice: (data,offset,path=VOICE_FILE) => {
        if (size(path)!==offset) throw Error('Reply length changed')
        const fd=openSync({path,flag:O_WRONLY | O_APPEND})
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
    const home=render
    const app=getApp()._options
    if (app.globalData) app.globalData.museOpen=true
    const scheduled=schedule(alarm)
    home.syncStatus(scheduled)
    let testing=false
    home.onSyncTest(()=>{
      if (render!==home || !home.idle || testing) return
      const label=testAlarm(alarm)
      testing=true
      home.syncStatus(label)
      if (label==='Exit now - 60s') {
        try {
          writeFileSync({path:marker,data:JSON.stringify({at:Date.now(),stage:'testing'}),options:{encoding:'utf8'}})
        } catch (_) {}
      }
    })
    if (scheduled==='Hourly set') {
      let local
      try { local=readJson({readFileSync},marker) } catch (_) {}
      const show=remote=>{
        const label=statusLine(local,remote,Date.now())
        if (label && !testing && render===home) home.syncStatus(label)
      }
      show()
      try { this.request({op:'hourlyStatus'},{timeout:3000}).then(show).catch(()=>{}) } catch (_) {}
    }
    let inbox, event
    try {
      const files = new TransferFile()
      inbox = files.getInbox ? files.getInbox() : files.inbox
      event = files.getInbox ? 'NEWFILE' : 'newfile'
    } catch (_) { /* Cached artwork still works without a Bluetooth inbox. */ }
    try {
      stopSync = watchPortrait({
        size,now:()=>Date.now(),idle:()=>render.idle,awake,status:render.avatarStatus,quick:true,
        receipt:(part,action)=>this.request({op:'avatarReceipt',part,action},{timeout:3000}).catch(()=>{}),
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
        palette:render.palette,motion:render.motion,extra:render.extra,
        request:data=>this.request(data,{timeout:5000}),
        every:(fn,ms)=>setInterval(fn,ms),cancel:id=>clearInterval(id),
        listen:fn=>inbox.on(event,fn),unlisten:fn=>inbox.off(event,fn),
        next:()=>inbox.getNextFile(),display:render.display
      })
    } catch (_) { render.avatarStatus('Avatar unavailable') }
  },
  onDestroy() {
    const app=getApp()._options
    if (app.globalData) app.globalData.museOpen=false
    if (stopSync) stopSync()
    stopSync=null
    if (session) session.close()
    if (render) render.close()
    render=null
  }
}))
