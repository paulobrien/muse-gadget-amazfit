import {BasePage} from '@zeppos/zml/base-page'
import {createWidget,widget,prop,align} from '@zos/ui'
import {replace} from '@zos/router'
import {setPageBrightTime,resetPageBrightTime} from '@zos/display'

// Only the Bip Max build has this first page. Never ask for a Muse token
// or store a pairing code on the watch.
function setupPage(request,enter) {
  let busy=false,closed=false,timer,started=0,step='',lit=false
  const violet=0xc6afff, mint=0x79f6d1
  const label=(y,h,size,color,text='')=>createWidget(widget.TEXT,{
    x:16,y,w:400,h,text,text_size:size,color,align_h:align.CENTER_H,align_v:align.CENTER_V})
  label(32,40,26,violet,'Muse Lab')
  const phase=label(95,34,21,mint)
  const title=label(140,56,35,0xffffff)
  const line=label(218,42,24,0xede6ff)
  const detail=label(263,42,24,0xede6ff)
  const hint=label(317,40,20,violet)
  const buttonStyle={x:66,y:384,w:300,h:70,radius:35,text:'Check link',
    text_size:28,color:0x100e14,normal_color:violet,press_color:0x9a83d9,click_func:()=>check(true)}
  const button=createWidget(widget.BUTTON,buttonStyle)
  const views={
    checking:['','Checking link','Keep Zepp connected.','','','Checking…'],
    computer:['1 of 2   •   Zepp','Link your phone','Open Bip Max Setup','on your computer first.','Then tap below.','Link phone'],
    compare:['1 of 2   •   Zepp','','Compare with the code','on your computer.','Approve only if they match.','Check again'],
    muse:['2 of 2   •   Muse','Phone linked','Continue on your PC,','then approve in Muse.','Keep your phone nearby.','Check again'],
    other:['','Link in use','Check the setup window','on your computer.','Existing links are protected.','Retry'],
    offline:['','Check connection','Open Zepp on your phone','and check the internet.','','Retry']
  }
  function show(name,code) {
    const view=views[name]||views.offline
    step=name
    const heading=code ? (code.slice(0,6)+' '+code.slice(6)).toUpperCase() : view[1]
    for (const [item,value] of [[phase,view[0]],[title,heading],[line,view[2]],[detail,view[3]],[hint,view[4]]])
      item.setProperty(prop.TEXT,value)
    button.setProperty(prop.MORE,{...buttonStyle,text:view[5]})
    if (name==='compare' && !lit) {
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
      const result=await request({op:'setup',begin},{timeout:8000})
      if (closed) return
      if (result.step==='ready') {stop();enter();return}
      if (result.step==='compare' && !/^[a-f0-9]{12}$/.test(result.code)) throw Error()
      show(result.step,result.step==='compare'?result.code:null)
      if (!started && ['compare','muse'].includes(step)) started=Date.now()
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
