import { getSettings } from '@zos/display'
import { connectStatus } from '@zos/ble'
import { readFileSync, writeFileSync } from '@zos/fs'
import { marker, snapshot, notifyPhone } from '../lib/hourly'

// Single execution has a 600 ms budget. No JS timer, no reply wait and no
// foreground page. The companion is responsible for the network request.
let release
AppService({
  onInit() {
    const at=Date.now()
    const mark=stage=>{
      try { writeFileSync({path:marker,data:JSON.stringify({at,stage}),options:{encoding:'utf8'}}) } catch (_) {}
    }
    if (release) release()
    let app
    try { app=getApp()._options } catch (_) {}
    if (!app) return mark('noapp')
    if (app.globalData && app.globalData.museOpen) return mark('open')
    try {
      if (!connectStatus()) return mark('offline')
    } catch (_) { return mark('ble') }
    try {
      const bridge=app.messaging || (app.globalData && app.globalData.messaging)
      const request=snapshot({readFileSync},at)
      // At alarm time, independently of whether the phone responds later.
      try {
        const state=getSettings().screen.status
        if (state===1 || state===2) request.screen=state===2 ? 'off' : 'on'
      } catch (_) {}
      return new Promise(resolve=>{
        const done=stage=>{
          mark(stage)
          if (stage!=='hello') resolve()
        }
        try {
          const cancel=notifyPhone(bridge && bridge.transport,request,done,
            ()=>!!(app.globalData && app.globalData.museOpen))
          release=()=>{ if (cancel) cancel(); resolve() }
        } catch (_) { done('bridge') }
      })
    } catch (_) { mark('bridge') }
  },
  onDestroy() {
    if (release) release()
    release=null
  }
})
