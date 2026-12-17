import { test } from 'node:test'
import assert from 'node:assert/strict'
import { transformSync } from 'esbuild'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { createContext, SourceTextModule, SyntheticModule } from 'node:vm'

// Run real ZML and our entry points in separate watch/phone JS environments.
// Only the platform globals and transport across the Bluetooth boundary are fake.
function environment(globals, native = {}) {
  const context = createContext({
    ArrayBuffer, Uint8Array, Buffer, DataView, console, setTimeout, clearTimeout,
    setInterval, clearInterval, ...globals
  })
  const cache = new Map()
  function resolve(name, parent) {
    let src
    if (name.startsWith('@zeppos/')) src = import.meta.resolve(name)
    else if (native[name]) src = name
    else src = new URL(name.endsWith('.js') ? name : name + '.js', parent.identifier).href
    if (!cache.has(src)) {
      const opts = { context, identifier: src }
      const stub = native[name]
      let code
      if (!stub) {
        code = readFileSync(new URL(src), 'utf8')
        if (name.startsWith('@zeppos/zml/')) {
          code = transformSync(code, { target: 'es2019', format: 'esm' }).code
        }
      }
      const mod = stub ? new SyntheticModule(Object.keys(stub), function () {
        for (const key in stub) this.setExport(key, stub[key])
      }, opts) : new SourceTextModule(code, opts)
      cache.set(src, mod)
    }
    return cache.get(src)
  }
  return async file => {
    const mod = resolve('../' + file, { identifier: import.meta.url })
    await mod.link(resolve)
    await mod.evaluate()
  }
}

test('Zepp page and side service exchange a multi-packet recording over simulated BLE', { timeout: 5000 }, async () => {
  const peerSocket = new EventEmitter()
  const messages = new EventEmitter()
  const events = new EventEmitter()
  const widgets = []
  const files = new Map()
  const settingsStorage = new EventEmitter()
  let app, page, side, receive, envelope, played, timer
  let sends = 0, replies = 0
  const log = { getLogger: () => ({ debug() {}, info() {}, warn() {}, log() {}, error() {} }) }
  const port = 15
  const phone = environment({
    sideService: { appInfo: { app: { appName: 'Muse Mic' } } },
    Logger: log, messaging: { peerSocket }, settings: { settingsStorage },
    getApp: () => ({ port2: port }), AppSideService: config => { side = config }
  })
  // Zepp's phone runtime handles the handshake and strips the 16-byte device
  // envelope on the way in. It restores it when a peerSocket message returns.
  function deliver(bytes) {
    const copy = Uint8Array.from(bytes)
    setImmediate(() => receive(1, copy.buffer, copy.byteLength))
  }
  peerSocket.send = data => {
    replies++
    deliver(Buffer.concat([envelope, Buffer.from(data)]))
  }
  const ble = {
    addListener() {}, removeListener() {}, disConnect() {}, connectStatus: () => true,
    createConnect(fn) { receive = fn },
    send(data) {
      const bytes = Buffer.from(data)
      const kind = bytes.readUInt16LE(2)
      if (kind === 1) {
        const result = Buffer.from(bytes)
        result.writeUInt16LE(port, 6)
        deliver(result)
      } else if (kind === 4) {
        sends++
        envelope = bytes.subarray(0, 16)
        setImmediate(() => peerSocket.emit('message', Uint8Array.from(bytes.subarray(16)).buffer))
      }
    }
  }
  const osApp = {
    getPackageInfo: () => ({ appId: 1074936 }),
    postMessage: (name, data) => messages.emit(name, name, data),
    onMessage: (name, fn) => messages.on(name, fn),
    offMessage: (name, fn) => messages.off(name, fn)
  }
  const audio = Uint8Array.from({ length: 7209 }, (_, i) => (i * 73) % 256)
  const device = {
    '@zos/app': osApp, '@zos/ble': ble,
    '@zos/utils': { log, EventBus: EventEmitter, px: n => n },
    '@zos/timer': { setTimeout, clearTimeout },
    '@zos/display': { setPageBrightTime() {}, resetPageBrightTime() {},
      pauseDropWristScreenOff() {}, resetDropWristScreenOff() {} },
    '@zos/fs': {
      statSync: ({path}) => files.has(path) ? { size: files.get(path).byteLength } : undefined,
      readFileSync: ({path}) => files.get(path),
      writeFileSync: ({path, data}) => files.set(path, data.slice(0)),
      rmSync: ({path}) => files.delete(path) ? 0 : 1
    },
    '@zos/ui': {
      widget: { BUTTON: 1, TEXT: 2, ARC: 3, IMG: 4 },
      prop: { VISIBLE: 'visible', MORE: 'more', TEXT: 'text' }, align: {},
      createWidget(type, properties) {
        const widget = { type, visible: true, ...properties, setProperty(prop, value) {
          if (prop === 'more') Object.assign(this, value)
          else this[prop] = value
        } }
        widgets.push(widget)
        return widget
      }
    },
    '@zos/media': {
      id: { RECORDER: 1, PLAYER: 2 }, codec: { OPUS: 1 },
      create(id) {
        const callbacks = new EventEmitter()
        return {
          addEventListener: callbacks.on.bind(callbacks),
          event: { START: 'start', STOP: 'stop', PREPARE: 'prepare', PLAY: 'play',
            PAUSE: 'pause', COMPLETE: 'complete' },
          source: { FILE: 1 }, setFormat() {},
          setSource(_, { file }) { played = file },
          prepare() { callbacks.emit('prepare', true) },
          start() {
            if (id === 1) callbacks.emit('start', true)
            else { callbacks.emit('complete'); events.emit('played') }
          },
          stop() {
            if (id === 1) files.set('mic-check.opus', audio.buffer)
            callbacks.emit('stop')
          }
        }
      }
    }
  }
  const watch = environment({
    __$$app$$__: { __globals__: { __scopedGlobals__: {} } }, __$$module$$__: { id: 1 },
    __$$R$$__: name => device[name] || {},
    getApp: () => ({ _options: app }),
    App: o => { app = o }, Page: o => { page = o },
    setInterval: fn => { timer = fn; return 1 }, clearInterval: () => { timer = null }
  }, device)
  const shown = () => widgets.filter(w => w.visible && w.text).map(w => w.text)
  function tap(text) {
    const button = widgets.find(w => w.type === 1 && w.visible && w.text === text)
    assert.ok(button, 'Missing ' + text + ' in ' + shown())
    button.click_func()
  }
  await phone('app-side/index.js')
  await watch('app.js')
  try {
    side.onInit()
    app.onCreate()
    await watch('page/index.js')
    page.onInit()
    page.build()
    tap('Record')
    timer()
    tap('Stop')
    timer()
    assert.equal(sends, 0)
    const playedEvent = new Promise(resolve => events.once('played', resolve))
    tap('Phone test')
    await Promise.race([playedEvent, new Promise((_, reject) => {
      setTimeout(() => reject(Error('Phone timeout. Display shows ' + shown())), 1600).unref()
    })])
    assert.equal(sends, 4)
    assert.equal(replies, sends)
    assert.equal(played, 'data://mic-return.opus')
    assert.deepEqual(new Uint8Array(files.get('mic-return.opus')), audio)
    assert.ok(shown().includes('Reply verified'))
    tap('Delete')
    assert.equal(files.size, 0)
  } finally {
    page?.onDestroy?.()
    app?.onDestroy?.()
    side?.onDestroy?.()
  }
})
