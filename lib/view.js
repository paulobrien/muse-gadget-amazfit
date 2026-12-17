import { createWidget, widget, prop, align, anim_status, event, getImageInfo } from '@zos/ui'
import { LIMIT } from './session'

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
  return createWidget(widget.TEXT,{ x:36,y,w:394,h,text:'',text_size:size,color,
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
    const box = {x:i ? 351 : 43,y:90,w:72,h:108}
    const img = createWidget(widget.IMG,{...box,src:'muse/'+side+'calm0.png'})
    return value => img.setProperty(prop.MORE,{...box,src:'muse/'+side+value+'.png'})
  })
  const frame = {x:121,y:18,w:224,h:224}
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
  const sheet=createWidget(widget.IMG,{...frame,src:'muse/frame_0.png'})
  sheet.setProperty(prop.VISIBLE,false)
  attachTouch(sheet)
  let interval=null
  function display(src, edge=176) {
    if (closed || (edge!==176 && edge!==224)) return false
    // getImageInfo is documented for assets. Some firmware cannot inspect
    // data:// files. Validate reported dimensions when available.
    let info
    try { info=getImageInfo(src) } catch (_) {}
    if (info && info.width>0 && info.height>0) {
      const width=Number(info.width), height=Number(info.height)
      if (width===528 && height===704) edge=176
      else if (width===672 && height===896) edge=224
      else return 'Image '+width+'x'+height
    }
    let index=0
    const cell = () => ({x:233-edge/2,y:130-edge/2,w:edge,h:edge,src,
      pos_x:-(index%3)*edge,pos_y:-Math.floor(index/3)*edge})
    sheet.setProperty(prop.MORE,cell())
    sheet.setProperty(prop.VISIBLE,true)
    if (interval!=null) clearInterval(interval)
    if (animated) { face.setProperty(prop.ANIM_STATUS,anim_status.STOP); animated=false }
    face.setProperty(prop.VISIBLE,false)
    interval=setInterval(()=>{
      if (closed) return
      index=(index+1)%12
      sheet.setProperty(prop.MORE,cell())
    },250)
    return edge
  }
  return {
    display,
    update(phase,ms) {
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

export function buildView(main, remove, phone, muse, testMic, volume, toggleAuto) {
  let colours=theme(''), lastState
  const recolour=[]
  function button(x,y,w,h,size,label,base,click) {
    const props={x,y,w,h,radius:h/2,text:label,text_size:size,click_func:click}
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
  const arc = {x:8,y:8,w:450,h:450,radius:225,line_width:7,start_angle:-90,end_angle:270}
  const track = createWidget(widget.ARC,{...arc,color:0x211a32})
  const fill = createWidget(widget.ARC,{...arc,end_angle:-89,color:violet})
  const title = text(244,36,29,0xffffff)
  const info = text(278,34,25,violet)
  const extra = text(383,40,23,0xbfb2d9)
  const primary = button(107,290,252,68,32,'Speak',violet,main)
  const link = button(101,372,140,50,22,'Link phone',dark,muse)
  const test = button(253,372,112,50,22,'Test mic',dark,testMic)
  const auto = button(117,388,110,44,21,'Auto on',dark,toggleAuto)
  const discard = button(239,388,110,44,21,'Cancel',dark,remove)
  // Local recordings and failed sends can still be played or retried.
  const ask = button(105,284,256,58,29,'Ask Muse',violet,muse)
  const local = button(99,352,152,48,23,'Play local',dark,main)
  const done = button(263,352,104,48,23,'Done',dark,remove)
  const echo = button(160,410,146,40,21,'Phone test',dark,phone)
  const replay = button(110,332,246,52,27,'Play reply',mint,main)
  const again = button(125,394,114,44,22,'Resend',dark,muse)
  const clear = button(249,394,92,44,22,'Done',dark,remove)
  const total = text(277,25,22,mint)
  const rates = text(302,25,21,0xd4c5f2)
  const micPanel=createWidget(widget.FILL_RECT,{x:0,y:0,w:466,h:243,color:0})
  const micRows=[text(37,36,28,mint),text(82,34,25,pale),text(118,34,25,pale),
    text(154,34,25,pale),text(194,32,22,violet)]
  const controls = [micPanel,...micRows,primary,link,test,auto,discard,ask,local,done,echo,replay,again,clear,total,rates,info,extra]
  let avatarLine='', canShowSync=false
  let previousAuto='',mode='', previousTitle='', previousInfo='', previousExtra='', previousAngle=-1
  function render(state) {
    lastState=state
    const {phase,time,duration,localOnly,verified,voice,timing,elapsedMs,progress,stage,code,error}=state
    render.idle=phase==='idle'
    canShowSync=render.idle && !code && !error
    const ready=phase==='ready', summary=ready && timing && timing.totalMs!=null
    const transfer=phase==='voice' || phase==='bridge'
    const record=phase==='recording', play=phase==='playing'
    const color=record ? coral : play ? colours.second : colours.main
    face.update(phase,transfer ? elapsedMs : time)
    const next=phase+(summary?'Reply':'')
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
        total.setProperty(prop.TEXT,label+relay)
        rates.setProperty(prop.TEXT,(voice ? 'Up '+speed(timing.up)+'   Down '+speed(timing.down)
          : 'Echo '+speed(timing.echo))+' kB/s')
        visible=[total,rates,replay,again,clear]
      } else if (ready) {
        visible=[ask,local,done,echo]
        const check=localOnly && !verified && !voice && state.micCheck
        if (check) {
          const match=check.match==null ? 'No live data' : check.match ? 'Data matches' : 'Data changed'
          const lines=['Mic test','Time '+seconds(duration)+'   File '+seconds(check.audio),
            'Live '+seconds(check.live)+'   Size '+check.visible+'%',
            'Activity '+seconds(check.liveActive)+' / '+seconds(check.active),
            match+'   '+check.mode+'   Opus '+check.toc]
          if (check.probes) {
            const p=check.probes
            lines[0]=check.match===false ? 'Data changed' : 'Mic test'
            lines[2]='Live '+seconds(check.live)+'   '+check.mode+'   Size '+check.visible+'%'
            lines[4]='Seq '+p.seq+'   File '+p.file+'   At '+p.exact
          }
          micRows.forEach((row,i)=>row.setProperty(prop.TEXT,lines[i]))
          visible.push(micPanel,...micRows)
        }
      } else {
        primary.setProperty(prop.MORE,{x:107,y:render.idle ? 290 : 316,w:252,h:render.idle ? 68 : 62,radius:render.idle ? 34 : 31,text_size:31,
          text:record && !localOnly ? 'Stop & send' : labels[phase][1],normal_color:color,press_color:mix(color,0,0.16),color:0x100e14,click_func:main})
        visible=phase==='idle' ? [primary,link,test] : record ? [primary,info,auto,discard] : [primary,info,extra]
      }
      for(const item of visible) item.setProperty(prop.VISIBLE,true)
      track.setProperty(prop.VISIBLE,record || play || transfer)
      previousAngle=-1
    }

    let heading = ready ? (voice ? 'Muse reply' : verified ? 'Reply verified' : state.micInfo || 'Clip ready  '+seconds(duration)) : labels[phase][0]
    let line='', note=''
    if (phase==='idle') {
      heading=code ? code.slice(0,6)+' '+code.slice(6) : avatarLine
    } else if (record) {
      if (localOnly) heading='Mic test'
      if (state.auto) heading=state.auto
      const label=state.autoEnabled ? 'Auto on' : 'Auto off'
      if (previousAuto!==label) {
        auto.setProperty(prop.MORE,{text:label,click_func:toggleAuto})
        previousAuto=label
      }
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
    previousAuto=''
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
  render.display=face.display
  render.close=()=>{
    if (volumeTimer!=null) clearInterval(volumeTimer)
    face.close()
  }
  return render
}
