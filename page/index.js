import { create, id, codec } from '@zos/media'
import { statSync, rmSync } from '@zos/fs'
import { setPageBrightTime, resetPageBrightTime, pauseDropWristScreenOff, resetDropWristScreenOff } from '@zos/display'
import { createSession, FILE } from '../lib/session'
import { buildView } from '../lib/view'

function size() {
  try {
    const info = statSync({ path: FILE })
    return info ? info.size : 0
  } catch (_) { return 0 }
}

function erase() {
  try {
    if (!statSync({ path: FILE })) return true
    return rmSync({ path: FILE }) === 0 && !statSync({ path: FILE })
  } catch (_) { return false }
}

function awake(active) {
  // These are page-scoped, bounded overrides. Do not change audio volume.
  try {
    if (active) setPageBrightTime({ brightTime: 16000 })
    else resetPageBrightTime()
  } catch (_) {}
  try {
    if (active) pauseDropWristScreenOff({ duration: 16000 })
    else resetDropWristScreenOff()
  } catch (_) {}
}

let session
Page({
  build() {
    const render = buildView(() => session.main(), () => session.remove())
    session = createSession({
      recorder: () => create(id.RECORDER),
      player: () => create(id.PLAYER),
      opus: codec.OPUS,
      size, erase, awake,
      now: () => Date.now(),
      every: (fn, ms) => setInterval(fn, ms),
      cancel: timer => clearInterval(timer)
    }, render)
    session.open()
  },
  onDestroy() {
    if (session) session.close()
  }
})
