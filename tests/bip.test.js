import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createContext,SourceTextModule,SyntheticModule} from 'node:vm'

async function page(file) {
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
    '@zos/device':{getDeviceInfo:()=>({width:432,height:514})},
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
  assert.ok(items.some(i=>i.text==='Muse Lab'))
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
  assert.equal(frame.x+112,216)
  const ring=items.find(i=>i.kind===4)
  assert.equal(ring.x+ring.radius,216)
  assert.equal(ring.y+ring.radius,257)
  render.close()
})
