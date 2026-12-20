import { createWidget, widget, prop, align, anim_status, event, getImageInfo } from '@zos/ui'
import { LIMIT } from './session'
import {getDeviceInfo} from '@zos/device'

// Keep the progress ring centred, giving the taller display a larger portrait.
const device=getDeviceInfo()
const bip=Number(device.deviceSource)===11206915
const width=bip?432:Number(device.width)||466
const height=Number(device.height)||(width===432?514:466)
const rectangular=height!==width
const dx=Math.round(width/2)-233, centreY=Math.round(height/2)
const dy=centreY-233+(rectangular?16:0)
const avatarSize=rectangular?264:224

const violet = 0xc6afff, mint = 0x79f6d1, coral = 0xff896f
const dark = 0x242033, pale = 0xede6ff
const labels = {
  idle: ['', 'Speak'],
  arming: ['Opening mic', 'Cancel'],
  recording: ['Listening', 'Stop'],
  saving: ['Saving clip', 'Saving...'],
  voice: ['Connecting', 'Cancel'],
  bridge: ['Phone test', 'Cancel'],
  loading: ['Loading clip', 'Cancel'],
  playing: ['Playing', 'Stop'],
  stopping: ['Stop failed', 'Retry stop'],
  blocked: ['Cleanup failed', 'Retry cleanup']
}

function text(y,h,size,color) {
  return createWidget(widget.TEXT,{ x:36+dx,y:y+dy,w:394,h,text:'',text_size:size,color,
    align_h:align.CENTER_H,align_v:align.CENTER_V })
}

function mix(a,b,t) {
  const channel=n=>Math.round(((a>>n)&255)*(1-t)+((b>>n)&255)*t)
  return channel(16)*65536+channel(8)*256+channel(0)
}

function theme(pair) {
  if (!/^[0-9a-f]{12}$/.test(pair)) return {main:violet,second:mint,dark,pale,track:0x211a32}
  // Keep the primary label readable even with a very dark outfit.
  const accent=n=>{
    const c=parseInt(pair.slice(n,n+6),16)
    return ((c>>16)*3+((c>>8)&255)*6+(c&255))<1450 ? mix(c,0xffffff,0.50) : c
  }
  const main=accent(0),second=accent(6)
  return {main,second,dark:mix(0x111116,main,0.15),pale:mix(main,0xffffff,0.68),
    track:mix(0,main,0.21)}
}

const seconds = ms => (ms/1000).toFixed(1)+'s'
function speed(rate) {
  if (!(rate>0)) return '--'
  return rate>=100 ? String(Math.round(rate)) : rate.toFixed(1)
}

function portrait(volume, showVolume) {
  // Zepp paints later widgets in front. Keep the sparkle widgets behind
  // both portraits and outside the 224px frame even during a tap.
  const wings = ['l','r'].map((side,i) => {
    const box = {x:(i ? 351 : 43)+dx,y:rectangular?96:90,w:72,h:108}
    const img = createWidget(widget.IMG,{...box,src:'muse/'+side+'calm0.png'})
    return value => img.setProperty(prop.MORE,{...box,src:'muse/'+side+value+'.png'})
  })
  const frame = {x:233+dx-avatarSize/2,y:18,w:avatarSize,h:avatarSize}
  let face, animated = false
  try {
    if (widget.IMG_ANIM != null) {
      face = createWidget(widget.IMG_ANIM,{...frame,anim_path:'muse',anim_prefix:'frame',
        anim_ext:'png',anim_size:30,anim_fps:6,repeat_count:0,anim_repeat:true,anim_status:anim_status.STOP})
      face.setProperty(prop.ANIM_STATUS,anim_status.START)
      animated = true
    }
  } catch (_) { if (face) face.setProperty(prop.VISIBLE,false) }
  if (!animated) face = createWidget(widget.IMG,{...frame,src:'muse/frame_0.png'})
  let last='calm0', current=last, spark=null, closed=false
  function set(value) {
    if (closed || value===last) return
    last=value
    for (const show of wings) show(value)
  }
  function tap() {
    if (closed || spark!=null) return
    if ((mask&4) && calm) { action=8; actionFrame=0 }
    let n=0
    set('tap0')
    spark=setInterval(()=>{
      if (++n<4) return set('tap'+n)
      clearInterval(spark)
      spark=null
      set(current)
    },160)
  }
  function attachTouch(image) {
    if (!image.addEventListener) return
    if (event.MOVE==null || event.CLICK_UP==null) {
      image.addEventListener(event.CLICK_DOWN,tap)
      return
    }
    let touch=null
    const cancel=()=>{ touch=null }
    const valid=p=>p && Number.isFinite(p.x) && Number.isFinite(p.y)
    const move=p=>{
      if (closed || !touch || !valid(p)) return
      const dy=touch.y-p.y
      if (!touch.dragging) {
        const dx=Math.abs(p.x-touch.x)
        if (Math.max(dx,Math.abs(dy))<12) return
        if (dx>=Math.abs(dy)) return cancel()
        touch.dragging=true
        touch.level=volume()
        if (touch.level==null) {
          cancel()
          return showVolume(null)
        }
      }
      // Ignore finger jitter. Each 12 pixels moves one 5% step.
      const steps=Math.floor(Math.abs(dy)/12)*Math.sign(dy)
      if (!steps) return
      touch.y-=steps*12
      const target=Math.max(0,Math.min(100,touch.level+steps*5))
      if (target!==touch.level) touch.level=volume(target)
      showVolume(touch.level)
      if (touch.level==null) cancel()
    }
    image.addEventListener(event.CLICK_DOWN,p=>{
      touch=valid(p) ? {x:p.x,y:p.y,dragging:false} : null
    })
    image.addEventListener(event.MOVE,move)
    image.addEventListener(event.CLICK_UP,p=>{
      move(p)
      if (touch && !touch.dragging) tap()
      cancel()
    })
    if (event.MOVE_OUT!=null) image.addEventListener(event.MOVE_OUT,cancel)
  }
  attachTouch(face)
  // Reserve the downloaded layer now, below both rings. A sheet may
  // arrive long after the rest of the page has been built.
  // Scale the entire 3x4 sheet inside a one-cell viewport so each animation
  // step still selects one frame. The Active keeps its original native crop.
  let sheet,viewport
  if (rectangular && widget.GROUP!=null) {
    try {
      viewport=createWidget(widget.GROUP,frame)
      sheet=viewport.createWidget(widget.IMG,{x:0,y:0,w:avatarSize,h:avatarSize,src:'muse/frame_0.png'})
    } catch (_) {
      if (viewport) viewport.setProperty(prop.VISIBLE,false)
      viewport=null
    }
  }
  if (!sheet) sheet=createWidget(widget.IMG,{...frame,src:'muse/frame_0.png'})
  const layer=viewport || sheet
  layer.setProperty(prop.VISIBLE,false)
  attachTouch(layer)
  let interval=null, poses='', offset=-1
  let reactions='',mask=0,action=-1,actionFrame=0,calm=true,making=false
  function extra(src,bits) {
    if (closed || !Number.isInteger(bits) || bits<1 || bits>7) return false
    let info
    try { info=getImageInfo(src) } catch (_) {}
    if (info && info.width>0 && info.height>0 && (Number(info.width)!==672 || Number(info.height)!==896)) return false
    reactions=src
    mask=bits
    action=(mask&1) && calm ? 0 : -1
    actionFrame=0
    return true
  }
  function motion(src) {
    if (closed) return false
    let info
    try { info=getImageInfo(src) } catch (_) {}
    if (info && info.width>0 && info.height>0 && (Number(info.width)!==672 || Number(info.height)!==896)) return false
    poses=src
    return true
  }
  function display(src, edge=176, preview=false) {
    if (closed || (edge!==176 && edge!==224)) return false
    // getImageInfo is documented for assets. Some firmware cannot inspect
    // data:// files. Validate reported dimensions when available.
    let info
    try { info=getImageInfo(src) } catch (_) {}
    if (info && info.width>0 && info.height>0) {
      const width=Number(info.width), height=Number(info.height)
      if (preview) {
        if (width!==224 || height!==224) return 'Invalid preview'
      } else if (width===528 && height===704) edge=176
      else if (width===672 && height===896) edge=224
      else return 'Image '+width+'x'+height
    }
    let index=0
    poses=reactions=''
    mask=0
    action=-1
    const cell = () => {
      const moving=poses && offset>=0
      let frame=moving ? offset+Math.floor(index/2) : index
      let currentSheet=moving ? poses : src
      if (reactions && action>=0 && calm) {
        frame=action+actionFrame++
        currentSheet=reactions
        if (actionFrame===4) action=-1
      } else if (reactions && making && (mask&2)) {
        frame=4+index%4
        currentSheet=reactions
      }
      if (viewport) {
        const unit=avatarSize
        return {x:-(frame%3)*unit,y:-Math.floor(frame/3)*unit,
          w:preview?unit:unit*3,h:preview?unit:unit*4,auto_scale:true,src:currentSheet}
      }
      return {x:233+dx-edge/2,y:18+(avatarSize-edge)/2,w:edge,h:edge,src:currentSheet,
        pos_x:-(frame%3)*edge,pos_y:-Math.floor(frame/3)*edge}
    }
    sheet.setProperty(prop.MORE,cell())
    layer.setProperty(prop.VISIBLE,true)
    if (interval!=null) clearInterval(interval)
    if (animated) { face.setProperty(prop.ANIM_STATUS,anim_status.STOP); animated=false }
    face.setProperty(prop.VISIBLE,false)
    interval=null
    if (preview) return edge
    interval=setInterval(()=>{
      if (closed) return
      index=(index+1)%12
      sheet.setProperty(prop.MORE,cell())
    },250)
    return edge
  }
  return {
    display,motion,extra,
    update(phase,ms,waiting) {
      const thinking=phase==='voice' || phase==='bridge'
      calm=(phase==='idle' || phase==='ready') && !waiting
      if (!calm) action=-1
      making=thinking && ms>=3000 && ms<7000
      offset=thinking ? (ms>=7000 ? 6 : 0) : phase==='recording' || waiting ? 6 : -1
      const i=Math.floor(ms/200)%5
      current=phase==='recording' ? 'listen'+i : phase==='playing' ? 'speak'+i
        : phase==='voice' || phase==='bridge' ? 'think'+i : 'calm0'
      if (spark==null) set(current)
    },
    close() {
      closed=true
      if (interval!=null) clearInterval(interval)
      if (spark!=null) clearInterval(spark)
      if (animated) face.setProperty(prop.ANIM_STATUS,anim_status.STOP)
    }
  }
}

export function buildView(main, remove, phone, muse, speakAgain, volume, toggleChat) {
  let colours=theme(''), lastState
  const recolour=[]
  function button(x,y,w,h,size,label,base,click) {
    const props={x:x+dx,y:y+dy,w,h,radius:h/2,text:label,text_size:size,click_func:click}
    const style=()=>{
      const bg=base===dark ? colours.dark : base===mint ? colours.second : colours.main
      return {...props,normal_color:bg,press_color:base===dark ? mix(bg,colours.main,0.25) : mix(bg,0,0.16),
        color:base===dark ? colours.pale : 0x100e14}
    }
    const item=createWidget(widget.BUTTON,style())
    recolour.push(()=>item.setProperty(prop.MORE,style()))
    return item
  }
  let volumeTimer=null
  function showVolume(level) {
    title.setProperty(prop.TEXT,level==null ? 'Volume unavailable' : 'Volume '+level+'%')
    if (volumeTimer!=null) clearInterval(volumeTimer)
    volumeTimer=setInterval(()=>{
      clearInterval(volumeTimer)
      volumeTimer=null
      title.setProperty(prop.TEXT,previousTitle)
    },1300)
  }
  const face = portrait(volume,showVolume)
  const radius=rectangular?207:225
  const arc = {x:233+dx-radius,y:centreY-radius,w:radius*2,h:radius*2,radius,line_width:7,start_angle:-90,end_angle:270}
  const track = createWidget(widget.ARC,{...arc,color:0x211a32})
  const fill = createWidget(widget.ARC,{...arc,end_angle:-89,color:violet})
  const title = text(244,36,29,0xffffff)
  const info = text(278,34,25,violet)
  const extra = text(383,40,23,0xbfb2d9)
  const primary = button(107,290,252,68,32,'Speak',violet,main)
  const sync=text(416,30,17,0xbfb2d9)
  const link = button(101,372,128,44,21,'Link phone',dark,muse)
  // Fixed labels survive palette refreshes. The session chooses which
  // button is visible and supplies the same flag to the voice request.
  const chatOff=button(239,372,126,44,22,'Chat off',violet,toggleChat)
  const chatOn=button(239,372,126,44,22,'Chat on',mint,toggleChat)
  const discard = button(161,388,144,46,22,'Cancel',dark,remove)
  // Local recordings and failed sends can still be played or retried.
  const ask = button(105,284,256,58,29,'Ask Muse',violet,muse)
  const local = button(99,352,152,48,23,'Play local',dark,main)
  const done = button(263,352,104,48,23,'Done',dark,remove)
  const echo = button(160,410,146,40,21,'Phone test',dark,phone)
  const again = button(110,332,246,52,28,'Speak',mint,speakAgain)
  const replay = button(125,394,114,44,22,'Replay',dark,main)
  const clear = button(249,394,92,44,22,'Done',dark,remove)
  const total = text(277,25,22,mint)
  const rates = text(302,25,21,0xd4c5f2)
  const controls = [sync,primary,link,chatOff,chatOn,discard,ask,local,done,echo,replay,again,clear,total,rates,info,extra]
  let pulse=null, prompted=false
  function stopPulse() {
    if (pulse==null) return
    clearInterval(pulse)
    pulse=null
    again.setProperty(prop.MORE,{normal_color:colours.second})
  }
  function pulseOnce() {
    let step=0
    pulse=setInterval(()=>{
      const intensity=0.32*Math.sin(Math.PI*++step/10)
      if (step>=10) return stopPulse()
      again.setProperty(prop.MORE,{normal_color:mix(colours.second,0xffffff,intensity)})
    },70)
  }
  let avatarLine='', canShowSync=false
  let mode='', previousTitle='', previousInfo='', previousExtra='', previousAngle=-1
  function render(state) {
    lastState=state
    const {phase,time,duration,verified,voice,timing,elapsedMs,progress,stage,code,error}=state
    render.idle=phase==='idle'
    canShowSync=render.idle && !code && !error
    const ready=phase==='ready', summary=ready && timing && timing.totalMs!=null
    if (!voice) prompted=false
    if (!summary || !state.yourTurn) stopPulse()
    else if (!prompted) { prompted=true; pulseOnce() }
    const transfer=phase==='voice' || phase==='bridge'
    const record=phase==='recording', play=phase==='playing'
    const color=record ? coral : play ? colours.second : colours.main
    face.update(phase,transfer ? elapsedMs : time,summary && (state.secondsLeft || state.yourTurn))
    const next=phase+(summary?'Reply':render.idle && state.chat?'Chat':'')
    if (mode!==next) {
      if (volumeTimer!=null) {
        clearInterval(volumeTimer)
        volumeTimer=null
        title.setProperty(prop.TEXT,previousTitle)
      }
      mode=next
      for(const item of controls) item.setProperty(prop.VISIBLE,false)
      let visible
      if (summary) {
        const relay = timing.relayMs==null ? '' : '   Relay '+seconds(timing.relayMs)
        const label=seconds(timing.totalMs)+' total'
        total.setProperty(prop.TEXT,timing.audibleMs!=null ? 'Started '+seconds(timing.audibleMs)+'   Saved '+seconds(timing.totalMs) : label+relay)
        rates.setProperty(prop.TEXT,(voice ? 'Up '+speed(timing.up)+'   Down '+speed(timing.down)
          : 'Echo '+speed(timing.echo))+' kB/s')
        visible=[total,rates,replay,again,clear]
      } else if (ready) {
        visible=[ask,local,done,echo]
      } else {
        primary.setProperty(prop.MORE,{x:107+dx,y:dy+(render.idle ? 290 : 316),w:252,h:render.idle ? 68 : 62,radius:render.idle ? 34 : 31,text_size:31,
          text:record ? 'Stop & send' : labels[phase][1],normal_color:color,press_color:mix(color,0,0.16),color:0x100e14,click_func:main})
        visible=phase==='idle' ? [sync,primary,link,state.chat ? chatOn : chatOff] : record ? [primary,info,discard] : [primary,info,extra]
      }
      for(const item of visible) item.setProperty(prop.VISIBLE,true)
      track.setProperty(prop.VISIBLE,record || play || transfer)
      previousAngle=-1
    }

    let heading = ready ? (voice ? (state.yourTurn ? 'Your turn' : 'Muse reply') : verified ? 'Reply verified' : 'Clip ready  '+seconds(duration)) : labels[phase][0]
    if (summary && voice && state.secondsLeft) heading=(state.yourTurn ? 'Your turn' : 'Chat open')+'  '+state.secondsLeft+'s'
    let line='', note=''
    if (phase==='idle') {
      heading=code ? code.slice(0,6)+' '+code.slice(6) : avatarLine
    } else if (record) {
      line=seconds(time)+' / '+(LIMIT/1000)+'s'
    } else if (play) {
      heading=voice ? 'Muse speaking' : verified ? 'Phone reply' : 'Playing clip'
      line=seconds(time)+' / '+seconds(duration)
      if (timing) note='Ready in '+seconds(timing.totalMs)
    } else if (transfer) {
      if (phase==='voice') heading=stage==='Receiving' ? 'Downloading' : stage
      if (timing) {
        line=progress<0 ? seconds(elapsedMs) : Math.floor(progress*100)+'%   '+seconds(elapsedMs)
        if (stage==='Receiving' && timing.downloadedMs) line=seconds(timing.downloadedMs)+' of audio'
        const rate=phase==='bridge' ? timing.echo : stage==='Receiving' ? timing.down : timing.up
        if (rate>0) note=(stage==='Asking Muse' && phase==='voice' ? 'Sent at ' : '')+speed(rate)+' kB/s'
      }
    }
    heading=error || heading
    if (heading!==previousTitle) {
      previousTitle=heading
      if (volumeTimer==null) title.setProperty(prop.TEXT,heading)
    }
    if (line!==previousInfo) { info.setProperty(prop.TEXT,line); previousInfo=line }
    if (note!==previousExtra) { extra.setProperty(prop.TEXT,note); previousExtra=note }
    if (transfer) track.setProperty(prop.VISIBLE,progress>=0)
    const ratio=transfer ? progress : play ? time/Math.max(1,duration) : record ? time/LIMIT : 0
    const angle=Math.max(0,Math.round(360*ratio))
    if (angle!==previousAngle) {
      previousAngle=angle
      fill.setProperty(prop.VISIBLE,angle>0)
      if (angle) fill.setProperty(prop.MORE,{...arc,color,end_angle:-90+angle})
    }
  }
  render.palette=pair=>{
    colours=theme(pair)
    for (const update of recolour) update()
    track.setProperty(prop.MORE,{...arc,color:colours.track})
    for (const [item,color] of [[title,colours.pale],[info,colours.main],[extra,colours.pale],
        [total,colours.second],[rates,colours.pale]]) item.setProperty(prop.MORE,{color})
    mode=''
    if (lastState) render(lastState)
  }
  render.avatarStatus=label=>{
    avatarLine=label
    if (canShowSync) {
      previousTitle=label
      if (volumeTimer==null) title.setProperty(prop.TEXT,label)
    }
  }
  render.onSyncTest=fn=>sync.addEventListener(event.CLICK_UP,fn)
  render.syncStatus=label=>sync.setProperty(prop.TEXT,label)
  render.motion=face.motion
  render.extra=face.extra
  render.display=face.display
  render.close=()=>{
    stopPulse()
    if (volumeTimer!=null) clearInterval(volumeTimer)
    face.close()
  }
  return render
}
