import { createWidget, widget, prop, align } from '@zos/ui'
import { LIMIT } from './session'

const INK = 0x100f18
const MINT = 0x72f5d2
const CORAL = 0xff776c
const LILAC = 0xbba5ff
const labels = {
  voice: ['Ask Muse', 'Cancel'],
  idle: ['Muse Mic', 'Record'],
  arming: ['Opening mic', 'Cancel'],
  recording: ['Recording', 'Stop'],
  saving: ['Saving clip', 'Saving...'],
  ready: ['Clip ready', 'Play local'],
  bridge: ['Phone test', 'Cancel'],
  loading: ['Loading clip', 'Cancel'],
  playing: ['Playing', 'Stop'],
  stopping: ['Stop failed', 'Retry stop'],
  blocked: ['Delete failed', 'Retry delete']
}

function text(y, height, size, color) {
  return createWidget(widget.TEXT, {
    x: 45, y, w: 376, h: height, text: '', text_size: size, color,
    align_h: align.CENTER_H, align_v: align.CENTER_V
  })
}

function button(y, w, h, caption, normal, pressed, foreground, click) {
  return {
    x: (466 - w) / 2, y, w, h, radius: h / 2, text: caption,
    normal_color: normal, press_color: pressed, color: foreground,
    text_size: h > 70 ? 34 : 26, click_func: click
  }
}

function clock(ms) {
  const seconds = Math.floor(ms / 1000)
  return '0:' + (seconds < 10 ? '0' : '') + seconds + '.' + Math.floor(ms / 100) % 10
}

function seconds(ms) {
  return (ms / 1000).toFixed(1) + 's'
}

function speed(rate) {
  if (!(rate > 0)) return '--'
  return rate >= 100 ? String(Math.round(rate)) : rate.toFixed(1)
}

export function buildView(main, remove, phone, muse) {
  const arc = {
    x: 8, y: 8, w: 450, h: 450, radius: 225,
    line_width: 8, start_angle: -90, end_angle: 270
  }
  createWidget(widget.ARC, { ...arc, color: 0x242134 })
  const progressArc = createWidget(widget.ARC, { ...arc, end_angle: -89, color: LILAC })
  const logo = createWidget(widget.IMG, { x: 193, y: 48, w: 80, h: 52, src: 'signal.png' })
  const echo = createWidget(widget.BUTTON, button(46, 180, 54, 'Phone test', 0x242134, 0x413b56, 0xe1daf8, phone))
  const link = createWidget(widget.BUTTON, button(341, 196, 60, 'Link phone', 0x242134, 0x413b56, 0xe1daf8, muse))
  const fingerprint = text(144,106,40,0xffffff)
  const state = text(103, 46, 32, 0xe1daf8)
  const timer = text(144, 106, 86, 0xffffff)
  const total = text(147, 60, 48, 0xffffff)
  const rates = text(205, 36, 25, MINT)
  const action = createWidget(widget.BUTTON, button(248, 284, 82, 'Record', CORAL, 0xdc5f5a, INK, main))
  const detail = text(350, 48, 24, 0xb6aecb)
  const test = createWidget(widget.BUTTON, {
    ...button(341, 168, 60, 'Ask Muse', LILAC, 0x9681d6, INK, muse), x: 86
  })
  const trash = createWidget(widget.BUTTON, {
    ...button(341, 116, 60, 'Delete', 0x242134, 0x413b56, 0xf7f4ff, remove), x: 264
  })
  let lastPhase = ''
  let lastDisplay = ''
  let lastError = ''
  let lastStage = ''
  return function render({ phase, time, duration, bytes, error, verified, progress, stage, code, voice, timing, elapsedMs }) {
    const ready = phase === 'ready'
    const record = phase === 'recording'
    const transfer = phase === 'bridge' || phase === 'voice'
    const summary = ready && timing && timing.totalMs != null
    const play = phase === 'playing'
    const accent = record || phase === 'idle' ? CORAL : ready || play ? MINT : LILAC
    if (phase !== lastPhase || error !== lastError || stage !== lastStage) {
      lastStage = stage
      lastPhase = phase
      lastError = error
      const [status, caption] = labels[phase]
      const saved = 'Saved ' + (bytes / 1024).toFixed(1) + ' KB'
      logo.setProperty(prop.VISIBLE,!ready)
      echo.setProperty(prop.VISIBLE,ready)
      link.setProperty(prop.VISIBLE,phase === 'idle')
      fingerprint.setProperty(prop.VISIBLE,!!code)
      timer.setProperty(prop.VISIBLE,!code && !summary)
      total.setProperty(prop.VISIBLE,!!summary)
      rates.setProperty(prop.VISIBLE,!!summary)
      if (summary) {
        total.setProperty(prop.TEXT,seconds(timing.totalMs)+' total')
        rates.setProperty(prop.TEXT, (voice ? 'Up '+speed(timing.up)+'   Down '+speed(timing.down)
          : 'Echo '+speed(timing.echo))+' kB/s')
      }
      if (code) fingerprint.setProperty(prop.TEXT,code.slice(0,6)+' '+code.slice(6))
      state.setProperty(prop.TEXT, error || (phase === 'voice' && timing ? stage : code ? 'Link code' : voice ? 'Muse reply' : ready ? (verified ? 'Reply verified' : saved)
        : play && verified ? 'Phone reply' : status))
      action.setProperty(prop.MORE, button(248, 284, 82, ready && (verified || voice) ? 'Play reply' : caption, accent,
        accent === CORAL ? 0xdc5f5a : accent === MINT ? 0x49c4a8 : 0x9681d6, INK, main))
      detail.setProperty(prop.VISIBLE, !ready && phase !== 'idle')
      test.setProperty(prop.VISIBLE, ready)
      trash.setProperty(prop.VISIBLE, ready)
      if (!ready) detail.setProperty(prop.TEXT, play ? (timing ? 'Ready in '+seconds(timing.totalMs) : 'Watch audio') : record ? '10 sec limit'
        : 'On watch')
    }
    const shown = transfer ? (progress < 0 ? (timing ? seconds(elapsedMs) : '...') : Math.floor(progress * 100) + '%') : clock(time)
    if (transfer) {
      let line = stage
      if (timing) {
        if (progress < 0) {
          line = phase === 'bridge' ? 'Connecting' : stage === 'Asking Muse'
            ? 'Sent at '+speed(timing.up)+' kB/s' : 'Via Zepp'
        } else {
          const rate = phase === 'bridge' ? timing.echo : stage === 'Sending' ? timing.up : timing.down
          line = speed(rate)+' kB/s   '+seconds(elapsedMs)
        }
      }
      detail.setProperty(prop.TEXT,line)
    }
    if (shown !== lastDisplay) {
      lastDisplay = shown
      timer.setProperty(prop.TEXT, shown)
    }
    const ratio = transfer ? progress : play ? time / Math.max(1, duration) : record ? time / LIMIT : 0
    progressArc.setProperty(prop.VISIBLE, ratio > 0)
    if (ratio > 0) {
      progressArc.setProperty(prop.MORE, { ...arc, color: accent, end_angle: -90 + Math.max(1, Math.round(360 * ratio)) })
    }
  }
}
