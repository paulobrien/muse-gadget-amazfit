import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createContext,SourceTextModule,SyntheticModule} from 'node:vm'

async function page(file,device={width:432,height:514}) {
  const items=[],timers=new Set()
  let registered,opened=0
  const context=createContext({Page(definition){registered=definition},setInterval(fn){timers.add(fn);return fn},clearInterval(fn){timers.delete(fn)}})
  const api={
    '@zos/ui':{widget:{TEXT:1,BUTTON:2,IMG:3,ARC:4},prop:{TEXT:1,MORE:2,VISIBLE:3},event:{},align:{},anim_status:{},
      getImageInfo(){},createWidget(kind,opts){
        const item={kind,...opts,addEventListener(){},setProperty(k,v){if(k===1)this.text=v;if(k===2)Object.assign(this,v)}}
        items.push(item);return item
      }},
    '@zos/router':{replace(opts){assert.equal(opts.url,'page/index');opened++}},'@zos/display':{setPageBrightTime(){},resetPageBrightTime(){}},
    '@zos/device':{getDeviceInfo:()=>device},
    '@zeppos/zml/base-page':{BasePage:x=>x},'./session':{LIMIT:30000}
  }
  const m=new SourceTextModule(readFileSync(new URL('../'+file,import.meta.url),'utf8'),{context})
  await m.link(id=>new SyntheticModule(Object.keys(api[id]),function(){for(const k in api[id])this.setExport(k,api[id][k])},{context}))
  await m.evaluate()
  return {mod:m.namespace,items,timers,registered,opened:()=>opened}
}

test('Bip Max registers a self-contained launch page and renders before Zepp replies',async()=>{
  const {mod,items,timers,registered,opened}=await page('page/setup.js')
  // A named export causes Zeus to emit a reference to an absent CommonJS global.
  assert.deepEqual(Object.keys(mod),[])
  assert.equal(typeof registered.build,'function')
  registered.build.call({request:async()=>{throw Error('phone disconnected')}})
  assert.ok(items.some(i=>i.text==='Muse'))
  assert.ok(items.some(i=>i.text==='Checking link'))
  await new Promise(r=>setImmediate(r))
  assert.ok(items.some(i=>i.text==='Check connection'))
  assert.equal(items.find(i=>i.kind===2).text,'Retry')
  assert.equal(opened(),0)
  registered.onDestroy()
  assert.equal(timers.size,0)
})

test('Bip Max setup requires a phone request, displays only the comparison code and exits after both approvals',async()=>{
  const {items,timers,registered,opened}=await page('page/setup.js')
  const states=[{step:'computer'},{step:'compare',code:'abcdef123456'},{step:'muse'},{step:'ready'}]
  const requests=[]
  registered.build.call({request:async m=>{requests.push(m);return states.shift()}})
  const flush=()=>new Promise(r=>setImmediate(r))
  await flush()
  const btn=items.find(i=>i.kind===2)
  assert.equal(btn.text,'Link phone')
  await btn.click_func()
  assert.equal(requests[1].begin,true)
  assert.ok(items.some(i=>i.text==='ABCDEF 123456'))
  const tick=[...timers][0]
  tick();await flush()
  assert.ok(items.some(i=>i.text==='Phone linked'))
  assert.equal(opened(),0)
  tick();await flush()
  assert.equal(opened(),1)
  assert.equal(timers.size,0)
  registered.onDestroy()
})

test('Bip Max centres the avatar, controls and progress ring within 432 by 514',async()=>{
  const {mod,items}=await page('lib/view.js')
  const render=mod.buildView()
  for(const phase of ['idle','recording','playing','voice','ready']) {
    render({phase,time:1,duration:1000,progress:0.25,stage:'Sending'})
    for(const item of items) {
      assert.ok(item.x>=0 && item.y>=0 && item.x+item.w<=432 && item.y+item.h<=514,item.text || item.src)
    }
  }
  const frame=items.find(i=>i.src==='muse/frame_0.png')
  assert.equal(frame.w,264)
  assert.equal(frame.x+132,216)
  assert.equal(frame.y,18)
  for (const item of items.filter(i=>i.text==='Speak' || i.text==='Ask Muse')) {
    assert.equal(item.x+item.w/2,216)
    assert.ok(item.y>=frame.y+frame.h)
  }
  const ring=items.find(i=>i.kind===4)
  assert.equal(ring.x+ring.radius,216)
  assert.equal(ring.y+ring.radius,257)
  render.close()
})


test('Bip viewport keeps twelve scaled frames aligned and a drag changes volume',async()=>{
  const timers=new Map(), hooks={}, levels=[]
  let group,cell
  const api={widget:{IMG:1,GROUP:2},prop:{MORE:1,VISIBLE:2},
    event:{CLICK_DOWN:1,MOVE:2,CLICK_UP:3},align:{},anim_status:{},
    getImageInfo:()=>({width:672,height:896}),
    createWidget(kind,options) {
      if (kind!==2) return {setProperty(){}}
      group=options
      return {setProperty(){},addEventListener(id,cb){hooks[id]=cb},
        createWidget(){ return {setProperty(k,v){if(k===1)cell=v}} }}
    }}
  const context=createContext({setInterval:(fn,ms)=>{timers.set(ms,fn);return ms},clearInterval:ms=>timers.delete(ms)})
  const code=readFileSync(new URL('../lib/view.js',import.meta.url),'utf8')
  const m=new SourceTextModule(code+'\nexport {portrait}',{context})
  await m.link(async spec=>{
    const data=spec==='@zos/ui'?api:spec==='@zos/device'?{getDeviceInfo:()=>({deviceSource:'11206915'})}:{LIMIT:30000}
    return new SyntheticModule(Object.keys(data),function(){for(const key in data)this.setExport(key,data[key])},{context})
  })
  await m.evaluate()
  const view=m.namespace.portrait(n=>n==null?50:(levels.push(n),n),()=>{})
  view.display('idle',224)
  assert.equal(group.x+group.w/2,216)
  assert.equal(group.w,264)
  for(let i=0;i<12;i++){
    assert.equal(cell.w,792)
    assert.equal(cell.h,1056)
    assert.equal(cell.auto_scale,true)
    assert.equal(-cell.x-3*cell.y,i*264)
    timers.get(250)()
  }
  hooks[1]({x:80,y:100})
  hooks[2]({x:80,y:76})
  hooks[3]({x:80,y:76})
  assert.deepEqual(levels,[60])
  view.close()
})
