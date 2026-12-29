import { checksum } from '../lib/voice.js'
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

test('Zepp page and side service exchange a recording and a distinct Muse response over simulated BLE', { timeout: 5000 }, async () => {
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
  let savedKey, approved = false, polls = 0, uploaded
  let last, alarmOptions, alarmCount=0, service, woke=false
  const host='https://test.example.workers.dev'
  const values=new Map([['muse-active-muse-origin-v1',host]])
  settingsStorage.getItem = name => values.get(name)
  settingsStorage.setItem = (name,key) => {
    values.set(name,key)
    if (name==='muse-active-muse-phone:'+host) savedKey=key
    if (name==='muse-active-muse-hourly-v1') last=key
  }
  const audio = Uint8Array.from({ length: 7209 }, (_, i) => (i * 73) % 256)
  let level=50, writes=0, denyVolume=false
  let pulses=0,recording=audio, opened=0, closed=0, plays=0, players=0, recorders=0, captures=0, turns=0
  const sample = Buffer.from(audio).reverse()
  const framed=Buffer.concat(Array.from({length:80},(_,i)=>{
    const frame=Buffer.alloc(53,i)
    frame.writeUInt32BE(45)
    frame[8]=72 // 20 ms mono SILK
    frame[9]=128
    return frame
  }))
  const telemetry=[]
  let checks=0
  // Model a 100 ms link per exchange, slower cloud requests and separate clocks.
  let ms = 0
  const watchClock = class extends Date { static now() { return ms+90000 } }
  const phoneClock = class extends Date { static now() { return ms+10000 } }
  const inbox = new EventEmitter()
  let check, parcel, download, release, offline=false
  inbox.getNextFile=()=>{const f=parcel;parcel=null;return f}
  const revision='b'.repeat(64), actions=[]
  const phone = environment({
    network:{downloader:{downloadFile(args) {
      download=args
      const task={}
      setImmediate(()=>task.onSuccess({statusCode:200,filePath:'data://download/resolved/source.png'}))
      return task
    }}},
    image:{convert:async args=>{
      assert.equal(args.filePath,'data://download/resolved/source.png')
      assert.match(args.targetFilePath,/^data:\/\/download\/muse-(?:motion-)?224-[01]\.png$/)
      assert.notEqual(args.targetFilePath,args.filePath)
      // A successful phone conversion can leave size reporting to the inbox.
      return {targetFilePath:args.targetFilePath}
    }},
    transferFile:{inbox:new EventEmitter(),getOutbox:()=>({enqueueFile(filePath,params) {
      const file=Object.assign(new EventEmitter(),{filePath,params,fileSize:512})
      setImmediate(()=>{
        parcel=file
        inbox.emit('NEWFILE')
        file.emit('change',{data:{readyState:'transferred'}})
        // The firmware announces completion before statSync sees the file.
        setTimeout(()=>files.set(filePath.slice(7),new ArrayBuffer(512)),15)
      })
      return file
    }})},
    Date: phoneClock,
    fetch: async ({url,headers,body}) => {
      if (url.endsWith('/link')) return {body:{key:'a'.repeat(64)}}
      assert.equal(headers.Authorization,'Bearer '+'a'.repeat(64))
      if (url.endsWith('/avatar-event')) return {body:{ok:true}}
      if (url.endsWith('/avatar')) {
        if (woke) {
          assert.equal(JSON.parse(body).origin,'hourly')
          assert.equal(JSON.parse(body).screen,'off')
        }
        if (JSON.parse(body).motion) {
          assert.equal(JSON.parse(body).parent,revision)
          return {body:{revision:'c'.repeat(64),edge:224,motion:true}}
        }
        assert.equal(JSON.parse(body).edge,224)
        assert.equal(JSON.parse(body).revision,woke ? revision : '')
        return {body:{revision,edge:224,palette:'ff99aa94ecff'}}
      }
      if (url.endsWith('/timing')) {
        telemetry.push(JSON.parse(body))
        if (turns===4) throw Error('simulated missing metrics service')
        return {body:{ok:true}}
      }
      if (url.endsWith('/status')) {
        checks++
        return {body:approved?{ready:true}:{code:'1234ab789def'}}
      }
      if (url.endsWith('/turn')) {
        ms += 700
        assert.equal(JSON.parse(body).stream,true)
        assert.equal(JSON.parse(body).continuous,true)
        assert.equal(JSON.parse(body).growing,true)
        assert.equal(JSON.parse(body).adaptive,true)
        assert.equal(JSON.parse(body).early,true,'Every question uses Fast playback')
        if (turns===6) assert.equal(JSON.parse(body).previous,'job')
        turns++
        uploaded = Buffer.from(JSON.parse(body).audio,'base64')
        return {body:{id:'job',chat:JSON.parse(body).chat===true}}
      }
      if (url.endsWith('/conversation')) {
        actions.push(JSON.parse(body).action)
        return {body:{ok:true}}
      }
      ms += 2000
      assert.ok(url.endsWith('/result'))
      assert.equal(JSON.parse(body).id,'job')
      if (turns===4 || turns===5) {
        const part=JSON.parse(body).part
        if (turns===5 && part===6) await new Promise(resolve=>{release=resolve})
        const full=turns===4 && part===1 ? Buffer.concat([sample,sample]) : turns===5 && part===6 && Buffer.concat(Array(7).fill(framed))
        const seal=full ? {bytes:full.length,crc:checksum(0,full)} : undefined
        return {body:{part,seal,growing:true,more:part<(turns===5?6:1),audio:(turns===5?framed:sample).toString('base64'),ms:1600}}
      }
      if (turns===3) {
        const part=JSON.parse(body).part
        if (part===1) await new Promise(resolve=>{ release=resolve })
        return {body:{part,more:part===0,audio:sample.toString('base64'),ms:1600,relayMs:part?4800:undefined}}
      }
      return {body:polls++?{audio:sample.toString('base64'),ms:1800,relayMs:3500,followUp:turns===1 || turns===6}:{waiting:true}}
    },
    sideService: { appInfo: { app: { appName: 'Muse' } } },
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
    ms += 100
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
  const device = {
    '@zos/ble/TransferFile': { default:class { getInbox() { if (offline) throw Error('offline'); return inbox } } },
    '@zos/alarm': { REPEAT_HOUR:3, REPEAT_ONCE:0, getAllAlarms:()=>[17,18].slice(0,alarmCount),
      set(opts){ alarmCount++; alarmOptions=opts; return 16+alarmCount } },
    '@zos/app': osApp, '@zos/ble': ble,
    '@zos/utils': { log, EventBus: EventEmitter, px: n => n },
    '@zos/timer': { setTimeout, clearTimeout },
    '@zos/display': { getSettings:()=>({screen:{status:2}}), setPageBrightTime() {}, resetPageBrightTime() {},
      pauseDropWristScreenOff() {}, resetDropWristScreenOff() {} },
    '@zos/fs': {
      O_RDONLY:0,O_WRONLY:1,O_APPEND:8,
      openSync({path,flag}) {
        if (flag===0 && !files.has(path)) return -1
        opened++
        if (flag===9) {
          assert.equal(path,'muse-reply.opus')
          return 99
        }
        assert.equal(flag,0)
        return files.get(path)
      },
      writeSync({fd,buffer,offset,length}) {
        assert.equal(fd,99)
        const path='muse-reply.opus'
        const joined=Uint8Array.from(Buffer.concat([Buffer.from(files.get(path)),Buffer.from(buffer,offset,length)]))
        files.set(path,joined.buffer)
        return length
      },
      readSync({fd,buffer,position,length}) {
        assert.ok(length>0 && length<=4096)
        const read=Math.min(length,Math.max(0,fd.byteLength-position))
        if (read) new Uint8Array(buffer).set(new Uint8Array(fd,position,read))
        return read
      },
      closeSync() { closed++ },
      readdirSync:()=>files.has('muse-voice-65.opus') ? [...files.keys()] : [],
      statSync: ({path}) => files.has(path) ? { size: files.get(path).byteLength } : undefined,
      readFileSync: ({path,options}) => {
        if (path==='muse-outfit.json') assert.equal(options.encoding,'utf8')
        return files.get(path)
      },
      writeFileSync: ({path, data,options}) => {
        if (path==='muse-outfit.json') assert.equal(options.encoding,'utf8')
        files.set(path,data.slice(0))
      },
      renameSync:({oldPath,newPath})=>{
        if (!files.has(oldPath)) return -1
        files.set(newPath,files.get(oldPath))
        files.delete(oldPath)
        return 0
      },
      rmSync: ({path}) => files.delete(path) ? 0 : 1
    },
    '@zos/router':{replace:()=>assert.fail('unexpected setup')},
    '@zos/device':{getDeviceInfo:()=>({width:466})},
    '@zos/ui': {
      getImageInfo:src=>{
        if (offline) throw Error('No image metadata')
        if (src.endsWith('224-0.png')) return {width:528,height:704}
        return {width:672,height:896}
      },
      widget: { BUTTON: 1, TEXT: 2, ARC: 3, IMG: 4, IMG_ANIM: 5, FILL_RECT: 6 },
      anim_status: { START: 1, STOP: 3 }, event: { CLICK_DOWN: 7, MOVE: 8, CLICK_UP: 9, MOVE_OUT: 10 },
      prop: { ANIM_STATUS:'anim_status', VISIBLE: 'visible', MORE: 'more', TEXT: 'text' }, align: {},
      createWidget(type, properties) {
        const widget = { type, visible: true, ...properties,
          touch:{},
          addEventListener(event,fn) { this.touch[event]=fn },
          setProperty(prop, value) {
          if (prop === 'more') Object.assign(this, value)
          else this[prop] = value
        } }
        widgets.push(widget)
        return widget
      }
    },
    '@zos/sensor': {
      Vibrator:class { start(opts){assert.equal(opts.mode,3);pulses++} },
      VIBRATOR_SCENE_SHORT_LIGHT:3
    },
    '@zos/media': {
      id: { RECORDER: 1, PLAYER: 2 }, codec: { OPUS: 1 },
      create(id) {
        // Simulate hardware that refuses a second media handle of the same type.
        if (id===1 && ++recorders>1) return null
        if (id===2 && ++players>1) return null
        const callbacks = new EventEmitter()
        return {
          getVolume() { assert.equal(id,2); return level },
          setVolume(n) {
            assert.equal(id,2)
            if (denyVolume) return false
            writes++
            level=n
            return true
          },
          addEventListener: callbacks.on.bind(callbacks),
          event: { START: 'start', STOP: 'stop', PREPARE: 'prepare', PLAY: 'play',
            PAUSE: 'pause', COMPLETE: 'complete' },
          source: { FILE: 1 }, setFormat() {},
          setSource(_, { file }) { played = file },
          prepare() { callbacks.emit('prepare', true) },
          start() {
            if (id === 1) { captures++; callbacks.emit('start', true) }
            else { plays++; callbacks.emit('play',true); callbacks.emit('complete'); events.emit('played') }
          },
          stop() {
            if (id === 1) files.set('mic-check.opus', recording.buffer)
            callbacks.emit('stop')
          }
        }
      }
    }
  }
  const watch = environment({
    Date: watchClock,
    __$$app$$__: { __globals__: { __scopedGlobals__: {} } }, __$$module$$__: { id: 1 },
    __$$R$$__: name => device[name] || {},
    getApp: () => ({ _options: app }),
    AppService: o=>{service=o}, App: o => { app = o }, Page: o => { page = o },
    setInterval: (fn,ms) => { if (ms===5000) { check=fn;return 2 }; if (ms > 100) return setInterval(fn,10); timer = fn; return 1 },
    clearInterval: id => { if (id === 1) timer = null; else clearInterval(id) }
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
    assert.equal(alarmOptions.delay,120)
    assert.equal(alarmOptions.url,'app-service/hourly')
    assert.equal(alarmOptions.repeat_type,3)
    assert.ok(shown().includes('First sync in 2m'))
    const face = widgets.find(w=>w.type===5)
    const [left,right] = widgets.filter(w=>w.type===4)
    function checkForeground(portrait,layer=widgets) {
      const rings=layer.filter(w=>w.type===3)
      assert.equal(rings.length,2)
      for(const ring of rings) assert.ok(widgets.indexOf(ring)>widgets.indexOf(portrait))
      assert.equal(portrait.w,224)
      assert.equal(portrait.h,224)
      assert.ok(widgets.indexOf(left)<widgets.indexOf(portrait))
      assert.ok(widgets.indexOf(right)<widgets.indexOf(portrait))
      assert.ok(portrait.x-left.x-left.w>=6 && right.x-portrait.x-portrait.w>=6)
    }
    checkForeground(face)
    assert.ok(!shown().includes('Muse'))
    const record = widgets.find(w=>w.text==='Speak')
    for (const w of widgets.filter(w=>w.visible && w.type===1)) {
      if (w!==record) assert.ok(w.y-record.y-record.h>=14)
      const dx=Math.abs(w.x+w.w/2-233)+(w.w-w.h)/2
      assert.ok(Math.hypot(dx,w.y+w.h/2-233)+w.h/2<=233)
    }
    assert.equal(face.anim_size,30)
    assert.equal(face.anim_status,1)
    assert.equal(face.anim_prefix,'frame')
    const lights = () => [left,right].map(w=>w.src)
    const drag=(image,start,end,x=220)=>{
      image.touch[7]({x:220,y:start})
      image.touch[8]({x,y:end})
      image.touch[9]({x,y:end})
    }
    drag(face,100,106)
    assert.equal(players,0)
    assert.equal(writes,0)
    assert.ok(lights().every(name=>name.includes('tap0')))
    assert.equal(sends,0)
    for (let i=0;i<60 && lights()[0].includes('tap');i++) await new Promise(resolve=>setTimeout(resolve,5))
    assert.ok(lights()[0].includes('calm'))
    drag(face,100,97,266)
    assert.equal(players,0)
    face.touch[7]({x:222,y:122})
    face.touch[10]()
    face.touch[9]({x:222,y:32})
    assert.equal(players,0)
    drag(face,148,100)
    assert.equal(level,70)
    assert.equal(writes,1)
    assert.ok(shown().includes('Volume 70%'))
    assert.equal(plays,0)
    assert.equal(captures,0)
    assert.ok(lights()[0].includes('calm'))
    drag(face,193,35)
    assert.equal(level,100)
    drag(face,40,196)
    assert.equal(level,35)
    drag(face,40,196)
    assert.equal(level,0)
    drag(face,190,70)
    assert.equal(level,50)
    assert.equal(players,1)
    assert.equal(sends,0)
    assert.ok(shown().includes('Chat off'))
    assert.ok(!shown().includes('Chat on'))
    assert.equal(files.has('muse-chat.bin'),false)
    tap('Chat off')
    tap('Chat on')
    assert.ok(shown().includes('Chat off'))
    const checkClean=enabled=>{
      assert.deepEqual([...files.keys()],['muse-chat.bin'])
      assert.deepEqual([...new Uint8Array(files.get('muse-chat.bin'))],[enabled ? 1 : 0])
    }
    assert.ok(!shown().includes('Test mic'))
    assert.ok(!shown().includes('Resend'))
    const waitFor = async text => {
      for (let i=0;i<100;i++) {
        if (shown().includes(text)) return
        await new Promise(resolve=>setTimeout(resolve,10))
      }
      assert.fail('Missing '+text+' in '+shown())
    }
    tap('Link phone')
    await waitFor('1234AB 789DEF')
    assert.equal(uploaded,undefined)
    approved = true
    tap('Link phone')
    await waitFor('Muse ready')
    const beforeRecord=checks
    tap('Speak')
    assert.ok(lights()[0].includes('listen'))
    assert.ok(shown().includes('Stop & send'))
    // Let the new START-time status check finish while the mic is active.
    for(let i=0;i<40 && checks===beforeRecord;i++) await new Promise(resolve=>setTimeout(resolve,5))
    assert.equal(checks,beforeRecord+1)
    assert.equal(turns,0)
    timer()
    tap('Stop & send')
    timer()
    assert.equal(uploaded,undefined)
    assert.ok(lights()[0].includes('think'))
    await waitFor('Your turn')
    assert.equal(pulses,1)
    assert.equal(captures,1)
    assert.ok(shown().includes('Speak'))
    assert.ok(!shown().includes('Resend'))
    assert.deepEqual(uploaded,Buffer.from(audio))
    assert.equal(polls,2)
    assert.ok(shown().includes('Up 24.0   Down 24.0 kB/s'), shown().join(', '))
    assert.ok(shown().includes('5.5s total   Relay 3.5s'), shown().join(', '))
    assert.equal(played,'data://muse-reply.opus')
    assert.deepEqual(Buffer.from(files.get('muse-reply.opus')),sample)
    for (let i=0;i<100 && !telemetry.length;i++) await new Promise(resolve=>setTimeout(resolve,3))
    assert.equal(telemetry.length,1)
    assert.deepEqual(Object.keys(telemetry[0]).sort(),['down','firstDataMs','id','startMs','totalMs','up','uploadMs'])
    assert.equal(telemetry[0].totalMs,5500)
    assert.ok(telemetry[0].uploadMs<=telemetry[0].firstDataMs)
    assert.ok(telemetry[0].firstDataMs<=telemetry[0].totalMs)
    assert.equal(telemetry[0].id,'job')
    const before={plays,players,sends}
    for (let i=1;i<=3;i++){
      tap('Replay')
      assert.equal(plays,before.plays+i)
      assert.equal(players,before.players)
      assert.equal(played,'data://muse-reply.opus')
      assert.equal(sends,before.sends)
      assert.equal(turns,1)
    }
    assert.equal(pulses,1)
    assert.equal(captures,1)
    // One tap goes directly from the reply to a new recording.
    // A full-length voice question exceeds the old 96 KiB buffer. Verify every byte.
    recording=Uint8Array.from({length:128001},(_,i)=>(i*31)%251)
    tap('Speak')
    assert.ok(shown().includes('0.0s / 30s'))
    ms+=29900
    timer()
    assert.ok(!shown().includes('Auto on'))
    ms+=100
    timer()
    timer()
    assert.ok(lights()[0].includes('think'))
    await waitFor('Muse reply')
    assert.equal(turns,2)
    assert.deepEqual(uploaded,Buffer.from(recording))
    assert.equal(opened,1+Math.ceil(recording.length/3456))
    assert.equal(closed,opened)
    assert.equal(recorders,1)
    assert.equal(players,1)
    assert.equal(captures,2)
    assert.equal(pulses,1)
    assert.equal(plays,before.plays+4)
    tap('Done')
    assert.ok(shown().includes('Speak'))
    checkClean(false)
    recording=audio
    tap('Speak')
    timer()
    tap('Stop & send')
    timer()
    await waitFor('1.6s of audio')
    assert.ok(shown().includes('Downloading'))
    assert.equal(plays,before.plays+4)
    assert.deepEqual(Buffer.from(files.get('muse-voice-0.opus')),sample)
    for(let i=0;i<60 && !release;i++) await new Promise(resolve=>setTimeout(resolve,3))
    release()
    await waitFor('Muse reply')
    assert.equal(played,'data://muse-voice-1.opus')
    const completePlays=plays
    const completeSends=sends
    tap('Replay')
    assert.equal(plays,completePlays+2)
    assert.equal(sends,completeSends)
    tap('Done')
    const prior=plays
    tap('Speak')
    timer()
    tap('Stop & send')
    timer()
    await waitFor('Muse reply')
    assert.equal(played,'data://muse-reply.opus')
    assert.equal(plays,prior+1)
    assert.deepEqual(Buffer.from(files.get('muse-reply.opus')),Buffer.concat([sample,sample]))
    assert.equal(opened,closed)
    tap('Replay')
    assert.equal(plays,prior+2)
    tap('Done')
    const chatLabels=()=>shown().filter(label=>label==='Chat on' || label==='Chat off')
    assert.deepEqual(chatLabels(),['Chat off'])
    tap('Chat off')
    assert.deepEqual(chatLabels(),['Chat on'])
    const beforeWarmup=checks
    recording=Uint8Array.from(framed)
    tap('Speak')
    assert.deepEqual(chatLabels(),[])
    timer()
    timer()
    timer()
    for(let i=0;i<40 && checks===beforeWarmup;i++) await new Promise(resolve=>setTimeout(resolve,5))
    assert.equal(checks,beforeWarmup+1)
    assert.equal(turns,4)
    tap('Stop & send')
    timer()
    // Hold the last binary batch. There are already 9.6 seconds of playable
    // data on disk, beyond the old early-start threshold.
    await waitFor('9.6s of audio')
    assert.equal(plays,prior+2)
    assert.deepEqual(Buffer.from(files.get('muse-reply.opus')),Buffer.concat(Array(6).fill(framed)))
    release()
    await waitFor('Chat open  12s')
    assert.equal(turns,5)
    assert.equal(checks,beforeWarmup+1)
    const question=Buffer.from(framed)
    for(let pos=0;pos<question.length;pos+=53) question.fill(0,pos+4,pos+8)
    assert.deepEqual(uploaded,question)
    assert.deepEqual(Buffer.from(recording),framed)
    assert.equal(played,'data://muse-reply.opus')
    assert.equal(plays,prior+3)
    assert.ok(!files.has('muse-voice-0.opus'))
    assert.deepEqual(Buffer.from(files.get('muse-reply.opus')),Buffer.concat(Array(7).fill(framed)))
    assert.equal(opened,closed)
    tap('Replay')
    assert.equal(played,'data://muse-reply.opus')
    assert.equal(plays,prior+4)
    for (let i=0;i<100 && telemetry.length<5;i++) await new Promise(resolve=>setTimeout(resolve,3))
    assert.equal(telemetry.length,5)
    assert.equal(telemetry[4].recordKbps,18)
    assert.equal(telemetry[4].questionBytes,4240)
    assert.equal(telemetry[4].uploadBytes,3680)
    files.set('muse-voice-65.opus',new ArrayBuffer(30))
    tap('Done')
    checkClean(true)
    for(const title of ['Your turn  12s','Chat open  12s']) {
      tap('Speak')
      timer()
      tap('Stop & send')
      timer()
      await waitFor(title)
    }
    const manual=captures
    ms+=12000
    timer()
    await waitFor('Chat ended')
    await new Promise(resolve=>setTimeout(resolve,20))
    assert.equal(captures,manual)
    assert.deepEqual(actions,['ready','done','ready','speak','ready','done'])
    tap('Done')
    checkClean(true)
    assert.deepEqual(chatLabels(),['Chat on'])
    check()
    for (let i=0;i<80 && !files.has('muse-outfit.json');i++) await new Promise(resolve=>setTimeout(resolve,5))
    // The first transfer reports the old dimensions despite 224 metadata.
    const fallback=widgets.find(w=>w.src==='data://cached-muse-224-0.png')
    assert.ok(fallback)
    assert.ok(widgets.indexOf(widgets.find(w=>w.type===3))>widgets.indexOf(fallback))
    assert.equal(fallback.w,176)
    assert.equal(fallback.h,176)
    assert.equal(fallback.x,145)
    assert.equal(fallback.y,42)
    assert.equal(JSON.parse(files.get('muse-outfit.json')).pending,true)
    assert.ok(shown().includes('Small avatar'))
    assert.deepEqual(chatLabels(),['Chat on'],'initial palette must preserve Chat mode')
    await new Promise(resolve=>setTimeout(resolve,26))
    assert.equal(Math.abs(fallback.pos_x)%176,0)
    assert.equal(Math.abs(fallback.pos_y)%176,0)
    ms+=31000
    check()
    for(let i=0;i<100 && JSON.parse(files.get('muse-outfit.json')).pending;i++) await new Promise(resolve=>setTimeout(resolve,5))
    assert.ok(!JSON.parse(files.get('muse-outfit.json')).pending)
    assert.equal(download.headers['Cache-Control'],'no-cache, no-store')
    assert.equal(download.headers['X-Muse-Revision'],revision)
    assert.equal(download.headers.Authorization,'Bearer '+savedKey)
    assert.equal(JSON.parse(files.get('muse-outfit.json')).revision,revision)
    assert.equal(face.visible,false)
    assert.ok(shown().includes('Avatar updated'))
    assert.deepEqual(chatLabels(),['Chat on'],'second palette must preserve Chat mode')
    const activeColour=widgets.find(w=>w.visible && w.text==='Chat on').normal_color
    assert.equal(activeColour,0x94ecff)
    tap('Chat on')
    assert.notEqual(widgets.find(w=>w.visible && w.text==='Chat off').normal_color,activeColour)
    assert.deepEqual(chatLabels(),['Chat off'])
    const sheet=widgets.find(w=>w.src==='data://cached-muse-224-1.png')
    assert.equal(widgets.find(w=>w.text==='Speak').normal_color,0xff99aa)
    assert.ok(sheet)
    checkForeground(sheet)
    drag(sheet,65,89)
    assert.equal(level,40)
    assert.ok(shown().includes('Volume 40%'))
    denyVolume=true
    drag(sheet,135,75)
    assert.equal(level,40)
    assert.ok(shown().includes('Volume unavailable'))
    assert.equal(players,1)
    await new Promise(resolve=>setTimeout(resolve,26))
    assert.ok(sheet.pos_x<0 || sheet.pos_y<0)
    assert.equal(Math.abs(sheet.pos_x)%224,0)
    assert.equal(Math.abs(sheet.pos_y)%224,0)
    assert.ok(!shown().includes('Muse'))
    assert.ok(shown().includes('Avatar updated'))
    ms+=11000
    check()
    await waitFor('Animations ready')
    assert.equal(JSON.parse(files.get('muse-outfit.json')).motion.parent,revision)
    page.onDestroy()
    offline=true
    recorders=0 // New page, one fresh recorder allowance.
    const previous=widgets.length
    assert.ok(files.has('cached-muse-224-1.png'))
    assert.equal(JSON.parse(files.get('muse-outfit.json')).path,'cached-muse-224-1.png')
    page.onInit()
    page.build()
    const restored=widgets.slice(previous)
    assert.ok(restored.length>5,'Page reinitialised')
    assert.ok(restored.some(w=>w.visible && w.text==='Chat off'))
    assert.ok(!restored.some(w=>w.visible && w.text==='Chat on'))
    assert.ok(restored.some(w=>w.src==='data://cached-muse-224-1.png'),JSON.stringify(restored.map(w=>w.text || w.src)))
    checkForeground(restored.find(w=>w.src==='data://cached-muse-224-1.png'),restored)
    assert.equal(restored.find(w=>w.text==='Speak').normal_color,0xff99aa)
    restored.find(w=>w.visible && w.text==='Chat off').click_func()
    assert.equal(new Uint8Array(files.get('muse-chat.bin'))[0],1)
    restored.find(w=>w.visible && w.text==='Speak').click_func()
    await new Promise(resolve=>setTimeout(resolve,40))
    assert.ok(restored.some(w=>w.visible && w.src==='data://cached-muse-motion-224-1.png' && w.pos_y<=-448))
    page.onDestroy()
    const again=widgets.length
    page.onInit()
    page.build()
    assert.deepEqual(widgets.slice(again).filter(w=>w.visible && /^Chat /.test(w.text)).map(w=>w.text),['Chat on'])
    assert.equal(alarmCount,1)
    page.onDestroy()
    app.onDestroy()
    ms+=120000
    woke=true
    const voiceCount=turns, micCount=captures, original=download
    // Fresh runtime for the closed-page wake. No timer APIs.
    let cold
    const background=environment({
      Date:watchClock, __$$app$$__:{__globals__:{__scopedGlobals__:{}}},__$$module$$__:{id:2},
      __$$R$$__:name=>name==='@zos/timer' ? {} : device[name] || {},
      App:o=>{cold=o}, getApp:()=>({_options:cold}),AppService:o=>{service=o},
      setTimeout:undefined,setInterval:undefined,clearTimeout:undefined,clearInterval:undefined
    },device)
    await background('app.js')
    cold.onCreate()
    await background('app-service/hourly.js')
    await service.onInit()
    assert.equal(JSON.parse(files.get('muse-wake.json')).stage,'handed')
    service.onDestroy()
    cold.onDestroy()
    for(let i=0;i<40 && (!last || JSON.parse(last).stage!=='current');i++)
      await new Promise(resolve=>setTimeout(resolve,5))
    assert.equal(JSON.parse(last).stage,'current')
    assert.equal(download,original)
    assert.equal(turns,voiceCount)
    assert.equal(captures,micCount)
    ms+=60000
    app.onCreate()
    page.onInit()
    const start=widgets.length
    page.build()
    await waitFor('Current 1m ago')
    assert.ok(widgets.slice(start).some(w=>w.visible && w.text==='Current 1m ago'))
    assert.equal(alarmCount,1)
    const status=widgets.slice(start).find(w=>w.visible && w.text==='Current 1m ago')
    status.touch[9]()
    status.touch[9]()
    assert.equal(status.text,'Exit now - 60s')
    assert.equal(alarmCount,2)
    assert.equal(alarmOptions.store,false)
    assert.equal(alarmOptions.delay,60)
    assert.equal(alarmOptions.repeat_type,0)
    assert.equal(JSON.parse(files.get('muse-wake.json')).stage,'testing')
  } finally {
    page?.onDestroy?.()
    const face = widgets.find(w=>w.type===5)
    if (face) assert.equal(face.anim_status,3)
    app?.onDestroy?.()
    side?.onDestroy?.()
  }
})
