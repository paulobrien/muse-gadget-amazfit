import {BasePage} from '@zeppos/zml/base-page'
import {createWidget,widget,prop,align} from '@zos/ui'
import {replace} from '@zos/router'
import {setPageBrightTime,resetPageBrightTime} from '@zos/display'

import {getDeviceInfo} from '@zos/device'

// Never ask for a Muse token
// or store a pairing code on the watch.
function setupPage(request,enter) {
  let busy=false,closed=false,timer,started=0,step='',lit=false
  const violet=0xc6afff, mint=0x79f6d1
  const device=getDeviceInfo()
  const width=Number(device.deviceSource)===11206915?432:Number(device.width)||466
  const round=width!==432
  const x=Math.round((width-400)/2)
  const label=(y,h,size,color,text='')=>createWidget(widget.TEXT,{
    x,y:round?Math.round(y*0.83)+10:y,w:400,h,text,text_size:size,color,align_h:align.CENTER_H,align_v:align.CENTER_V})
  label(32,40,26,violet,'Muse')
  const phase=label(95,34,21,mint)
  const title=label(140,56,35,0xffffff)
  const line=label(218,42,24,0xede6ff)
  const detail=label(263,42,24,0xede6ff)
  const hint=label(317,40,20,violet)
  const buttonStyle={x:Math.round((width-(round?220:300))/2),y:round?332:384,w:round?220:300,h:round?58:70,radius:35,text:'Check link',
    text_size:28,color:0x100e14,normal_color:violet,press_color:0x9a83d9,click_func:()=>check(true)}
  const button=createWidget(widget.BUTTON,buttonStyle)
  const views={
    checking:['','Checking link','Keep Zepp connected.','','','Checking…'],
    settings:['','Set up your relay','Open Muse settings in Zepp.','Test and save your URL.','','Check again'],
    active:['1 of 2   •   Zepp','','Enter this code on your PC.','Use the phone approval tool.','','Check again'],
    computer:['1 of 2   •   Zepp','Link your phone','Start setup on your PC.','Keep Zepp connected.','Then tap below.','Link phone'],
    compare:['1 of 2   •   Zepp','','Compare with the code','on your computer.','Approve only if they match.','Check again'],
    muse:['2 of 2   •   Muse','Phone linked','Continue on your PC,','then approve in Muse.','Keep your phone nearby.','Check again'],
    other:['','Link in use','Open the PC link window.','Check the selected relay.','','Check again'],
    offline:['','Check connection','Open Zepp on your phone','and check the internet.','','Retry']
  }
  function show(name,code) {
    const view=views[name]||views.offline
    step=name
    const heading=code ? (code.slice(0,6)+' '+code.slice(6)).toUpperCase() : view[1]
    for (const [item,value] of [[phase,view[0]],[title,heading],[line,view[2]],[detail,view[3]],[hint,view[4]]])
      item.setProperty(prop.TEXT,value)
    button.setProperty(prop.MORE,{...buttonStyle,text:view[5]})
    if ((name==='compare' || name==='active') && !lit) {
      try {setPageBrightTime({brightTime:45000});lit=true} catch (_) {}
    }
  }
  function stop() {
    closed=true
    if (timer!=null) clearInterval(timer)
    if (lit) try {resetPageBrightTime()} catch (_) {}
  }
  async function check(begin) {
    if (busy || closed) return
    busy=true
    if (begin) started=Date.now()
    try {
      const result=await request({op:'setup',begin:begin && step==='computer'},{timeout:8000})
      if (closed) return
      if (result.step==='ready') {stop();enter();return}
      if (['active','compare'].includes(result.step) && !/^[a-f0-9]{12}$/.test(result.code)) throw Error()
      show(result.step,['active','compare'].includes(result.step)?result.code:null)
      if (!started && ['compare','muse','active','settings','other'].includes(step)) started=Date.now()
    } catch (_) { if (!closed) show('offline') }
    finally {busy=false}
  }
  show('checking')
  timer=setInterval(()=>{
    if (started && Date.now()-started<300000 && ['muse','compare'].includes(step)) check(false)
  },5000)
  check(false)
  return stop
}

let stopSetup
Page(BasePage({
  build() {stopSetup=setupPage((data,opts)=>this.request(data,opts),()=>replace({url:'page/index'}))},
  onDestroy() {if (stopSetup) stopSetup();stopSetup=null}
}))
