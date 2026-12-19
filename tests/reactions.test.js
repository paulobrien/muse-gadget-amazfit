import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createContext,SourceTextModule,SyntheticModule} from 'node:vm'

test('reaction frames run once, never cross an outfit change, and follow local thinking cues',async()=>{
  const timers=new Map(),images=[]
  const api={widget:{IMG:1},prop:{MORE:1},event:{CLICK_DOWN:1},align:{},anim_status:{},
    getImageInfo:src=>src==='preview'?{width:224,height:224}:({width:672,height:896}),createWidget:()=>{
      const img={setProperty:(p,value)=>{if(p===1) img.cell=value},addEventListener:(_,cb)=>{img.tap=cb}}
      images.push(img)
      return img
    }}
  const context=createContext({setInterval:(fn,ms)=>{timers.set(ms,fn);return ms},clearInterval:ms=>timers.delete(ms)})
  const code=readFileSync(new URL('../lib/view.js',import.meta.url),'utf8')
  const mod=new SourceTextModule(code+'\nexport {portrait}',{context})
  await mod.link(async spec=>{
    const data=spec==='@zos/ui'? api : spec==='@zos/device'?{getDeviceInfo:()=>({width:466})}:{LIMIT:30000}
    return new SyntheticModule(Object.keys(data),function(){for(const k in data)this.setExport(k,data[k])},{context})
  })
  await mod.evaluate()
  const view=mod.namespace.portrait()
  const sheet=images.at(-1)
  view.display('idle',224)
  assert.ok(view.motion('pair'))
  assert.ok(view.extra('extras',7))
  const tick=()=>{
    timers.get(250)()
    const p=sheet.cell
    return [p.src,(0-p.pos_x-3*p.pos_y)/224]
  }
  for(let i=0;i<4;i++) assert.deepEqual(tick(),['extras',i])
  assert.equal(tick()[0],'idle')
  sheet.tap()
  for(let i=8;i<12;i++) assert.deepEqual(tick(),['extras',i])
  assert.equal(tick()[0],'idle')
  view.update('voice',1500,false)
  assert.equal(tick()[0],'pair')
  view.update('voice',3500,false)
  assert.equal(tick()[0],'extras')
  view.update('voice',7600,false)
  assert.ok(tick()[1]>=6)
  view.update('idle',0,false)
  view.display('new',224)
  assert.equal(tick()[0],'new')
  assert.ok(view.extra('partial',2))
  assert.equal(tick()[0],'new')
  assert.equal(view.display('new',224,true),'Invalid preview')
  assert.equal(view.display('preview',224,true),224)
  assert.equal(timers.has(250),false)
  assert.equal(sheet.cell.src,'preview')
  assert.equal(view.display('full',224),224)
  assert.equal(tick()[0],'full')
  view.close()
  assert.equal(timers.size,0)
})
