import { converted, loadSheet, storeSheet } from './sheets.js'
import { TurnHistory } from './history.js'
import { Container, getContainer } from '@cloudflare/containers'
import { DurableObject } from 'cloudflare:workers'
import { random, digest, vault } from './vault.js'

export class Voice extends Container {
  defaultPort = 8080
  sleepAfter = '90s'
  enableInternet = true
}

const send = (body, status=200) => Response.json(body,{status,headers:{'Cache-Control':'no-store'}})
const reject = () => send({error:'Access denied'},403)
const keyPattern = /^[0-9a-f]{64}$/
const codePattern = /^[0-9a-f]{12}$/
const pathOf = req => new URL(req.url).pathname
const token = req => (req.headers.get('Authorization') || '').replace(/^Bearer /,'')
// Relay deployment setting only. A phone cannot override the input speed.
const inputSpeed = 64
// The adaptive flag identifies clients that support relay-selected rates.
const replyKbps = 10
const maxQuestion = 288 * 1024 / 3 * 4 // base64 bytes
const appPaths = ['/timing','/status','/turn','/result','/avatar','/portrait']
const adminPaths = ['/admin/metrics','/admin/pair','/admin/phone','/admin/check','/admin/test','/admin/probe']
const busy = () => send({error:'Busy'},409)

export default {
  async fetch(req,env) {
    try {
      const url = new URL(req.url)
      const path = url.pathname
      if (url.protocol !== 'https:' || url.search) return reject()
      if (req.method === 'GET' && path === '/health') return send({version:'0.4.1'})
      if (req.method !== (path === '/portrait' ? 'GET' : 'POST')) return reject()
      if (path === '/link') {
        const key = random()
        return send({key,code:(await digest(key)).slice(0,12)})
      }
      if (!keyPattern.test(token(req))) return reject()
      if (adminPaths.includes(path)) {
        if (!keyPattern.test(env.ADMIN) || !crypto.subtle.timingSafeEqual(
          new TextEncoder().encode(token(req)), new TextEncoder().encode(env.ADMIN))) return reject()
      } else if (!appPaths.includes(path)) return reject()
      const n = path === '/portrait' ? 0 : Number(req.headers.get('Content-Length') || -1)
      if (n < 0 || n > (path === '/turn' ? maxQuestion + 1024 : 30000)) return send({error:'Clip size'},413)
      return await env.ROOM.get(env.ROOM.idFromName('watch')).fetch(req)
    } catch { return send({error:'Relay offline'},503) }
  }
}

// The internal container uses one newline-delimited reply per HTTP chunk.
// TCP boundaries are arbitrary. Do not expose the final envelope to the phone.
export async function readTurn(response,onClip) {
  if (!onClip || !response.headers.get('content-type')?.startsWith('application/x-ndjson'))
    return response.json()
  const reader=response.body.getReader(), decoder=new TextDecoder()
  let buffer='', final
  try {
    for (;;) {
      const {done,value}=await reader.read()
      if (done) break
      buffer+=decoder.decode(value,{stream:true})
      let end
      while ((end=buffer.indexOf('\n'))>=0) {
        if (end>180000) throw Error('Oversize reply part')
        const item=JSON.parse(buffer.slice(0,end))
        buffer=buffer.slice(end+1)
        if (final) throw Error('Trailing reply')
        if (item.clip) onClip(item.clip)
        else if (item.final) final=item.final
        else throw Error('Invalid reply')
      }
      if (buffer.length>180000) throw Error('Oversize reply part')
    }
    if (buffer || !final) throw Error('Truncated reply')
    return final
  } finally { reader.releaseLock() }
}

export class Room extends DurableObject {
  job = null
  lock = false
  metrics() {
    if (!this.history) this.history=new TurnHistory(this.ctx.storage)
    return this.history
  }
  async alarm() {
    const history=this.metrics()
    history.prune()
    await history.schedule()
  }
  async fetch(req) {
    const path = pathOf(req)
    const store = this.ctx.storage
    const current = await store.get('device')
    if (path === '/admin/metrics') {
      const history=this.metrics()
      const report=history.list()
      report.progressVersion=1
      await history.schedule()
      return send(report)
    }
    if (path === '/admin/check') {
      const phone = await store.get('phone')
      // The short code becomes a full hash only when the approved phone reconnects.
      return send({paired:!!current,linked:!!phone,confirmed:keyPattern.test(phone),last:this.last})
    }
    if (path === '/admin/probe') {
      if (!current || this.lock) return busy()
      this.lock = true
      try {
        const options = await req.json()
        if (options.reload) {
          // No call is active. An older PID 1 may ignore SIGTERM during rollout.
          const engine = getContainer(this.env.ENGINE,'watch')
          if (this.job && this.job.expires>Date.now()) return busy()
          if ((await this.engine({health:true})).version !== 24) {
            await engine.destroy()
            return send({status:'restarting'})
          }
        }
        if (options.streamTest===true && options.early===true) {
          let head=0,ms=0,seals=0,next=0
          const accept=part=>{
            if (!part.growing || !part.audio || part.part!==next++) throw Error('Synthetic reply order')
            ms+=part.ms
            if (part.seal?.bytes && Number.isInteger(part.seal.crc)) {
              if (!seals++) head=ms
            }
          }
          const last=await this.engine({stream:true,streamTest:true,early:true,replyKbps},accept)
          accept(last)
          return send({closedFiles:seals,headMs:head,totalMs:ms,replyKbps:last.replyKbps})
        }
        if (options.streamTest===true) {
          let first, firstMs
          const last=await this.engine({stream:true,streamTest:true,replyKbps},clip=>{
            if (clip.part===0 && clip.audio && clip.growing===true) {
              first=Date.now()
              firstMs=clip.ms
            }
          })
          return send({stream:!!first && last.part===1 && !!last.audio, growing:last.growing===true,
            firstMs,finalMs:last.ms,replyKbps:last.replyKbps,leadMs:first ? Date.now()-first : 0})
        }
        if (options.avatar === true) {
          // Exercise the same lookup and conversion without exposing the revision or image.
          const diagnostic = {avatar:'identity unavailable'}
          const edge = options.edge===224 ? 224 : 176
          const id = await this.updatePicture(current,null,diagnostic,edge,options.fresh===true,options.storedOnly===true)
          const pic = edge===224 ? this.largePicture : this.picture
          return send(id && pic?.id===id ? {avatar:'ready',bytes:pic.data.byteLength,source:diagnostic.source,saved:diagnostic.saved,
            ...(edge===224 ? {edge,feather:pic.feather,sides:pic.sides,sideFrames:pic.sideFrames} : {}),
            ...(pic.sourceWidth ? {sourceWidth:pic.sourceWidth,sourceHeight:pic.sourceHeight} : {}),
            ...(options.theme ? {theme:!!pic.palette} : {})} : diagnostic)
        }
        const result = await this.invoke(current,{probe:true})
        return send({status:result.status,registered:result.registered,error:result.error,
          stage:result.stage,reason:result.reason})
      } finally { this.lock = false }
    }
    if (path === '/admin/test') {
      const answer = await this.engine({audio:'AA=='})
      return send({inputSpeed,codec:answer.error === 'Clip format',engineVersion:(await this.engine({health:true})).version})
    }
    const body = path === '/portrait' ? {} : await req.json()
    if (path === '/admin/phone') {
      if (!codePattern.test(body.code) || this.lock) return busy()
      this.job = null
      await store.put('phone',body.code)
      return send({ok:true})
    }
    if (path === '/admin/pair') {
      if (current || this.lock) return busy()
      const fields = ['node_id','access_token','refresh_token','api_url_v2','noise_host','vm_id']
      if (!fields.every(k => typeof body[k] === 'string') ||
          !body.access_token || !body.refresh_token || !body.vm_id || !body.node_id) return reject()
      this.lock = true
      try {
        await store.put('device',await vault(this.env.VAULT,Object.fromEntries(fields.map(k=>[k,body[k]]))))
        return send({ok:true})
      } finally { this.lock = false }
    }
    const fingerprint = await digest(token(req))
    const code = fingerprint.slice(0,12)
    const allowed = await store.get('phone')
    if (path === '/timing') {
      // The current phone can only complete its own most recently delivered
      // result once. The association lives in memory and never enters SQL.
      const receipt=this.receipt
      if (!current || allowed!==fingerprint || !receipt || receipt.user!==fingerprint ||
          receipt.job!==body.id || receipt.until<=Date.now()) return reject()
      const ok=this.metrics().attach(receipt.seq,body,receipt.servedMs)
      if (ok) this.receipt=null
      return send({ok})
    }
    if (path === '/avatar' || path === '/portrait') {
      // Never authorise an image from a short link code. The client cannot choose an R2 key.
      if (!current || allowed !== fingerprint) return reject()
      if (path === '/portrait') {
        const revision = req.headers.get('X-Muse-Revision')
        const pic = [this.picture,this.largePicture].find(item=>item && item.id===revision)
        if (!pic || pic.expires <= Date.now()) return reject()
        return new Response(pic.data, {headers:{'content-type':'image/png','cache-control':'private, no-store'}})
      }
      if (this.lock) return busy()
      const edge = body.edge===224 ? 224 : 176
      const pending = edge===224 ? 'largeRefresh' : 'refresh'
      if (!this[pending]) this[pending] = this.updatePicture(current,body.revision,{},edge,false,false,body.theme===true)
        .finally(()=>{ this[pending]=null })
      const id = await this[pending]
      const pic = edge===224 ? this.largePicture : this.picture
      if (await store.get('phone') !== fingerprint) return reject()
      return send({revision:id,edge:edge===224 ? edge : undefined,palette:body.theme===true && pic?.id===id ? pic.palette : undefined})
    }
    if (allowed !== fingerprint && allowed !== code) return send({code})
    if (allowed === code) await store.put('phone',fingerprint)
    if (!current) return send({error:'Pair Muse'})
    if (path === '/status') {
      // Start a sleeping container while the linked watch records or uploads.
      // This is only a health check. It carries no credentials or audio and
      // must never block the real turn or create a Muse session.
      const now=Date.now()
      if (allowed===fingerprint && !this.lock && !this.job && !this.warming &&
          (!this.warmAfter || now>=this.warmAfter)) {
        this.warmAfter=now+45000
        this.warming=this.engine({health:true}).catch(()=>{}).finally(()=>{this.warming=null})
        this.ctx.waitUntil(this.warming)
      }
      return send({ready:true})
    }
    if (path === '/result') {
      const job = this.job
      if (!job || job.id !== body.id || job.user !== fingerprint || job.expires <= Date.now())
        return send({error:'Reply expired'})
      if (body.cancel===true && job.stream) {
        this.job=null
        job.cancelled=true
        job.progress.cancelMs=Date.now()-job.startedAt
        job.clips.length=0
        clearTimeout(job.expiry)
        if (job.abort) job.abort()
        if (job.wake) job.wake()
        return send({cancelled:true})
      }
      const requested=job.next
      if (job.stream && body.part!==requested) return send({error:'Reply expired'})
      job.progress.polls++
      job.progress.lastPollMs=Date.now()-job.startedAt
      if (!job.result && !job.clips.length) {
        // Keep this request open briefly so a ready reply can leave immediately.
        // The watch RPC allows 12.5 seconds including the phone connection.
        let timer
        try {
          await Promise.race([job.changed || job.pending, new Promise(resolve => { timer = setTimeout(resolve,3500) })])
        } finally { clearTimeout(timer) }
        if (job !== this.job || job.expires <= Date.now()) return send({error:'Reply expired'})
        if (requested!==job.next) return send({error:'Reply expired'})
        if (!job.result && !job.clips.length) {
          job.progress.emptyPolls++
          return send({waiting:true})
        }
      }
      if (job.clips.length && !job.result?.error) {
        job.next++
        const part=job.clips.shift()
        job.progress.returnedMs+=part.ms
        job.progress.lastReturnMs=Date.now()-job.startedAt
        if (job.continuous) {
          job.queued-=part.audio.length
          if (job.result) this.expire(job)
          else job.expires=Date.now()+150000
        }
        return send(part)
      }
      this.job = null
      clearTimeout(job.expiry)
      if (job.seq && job.result.audio) {
        this.receipt={user:fingerprint,job:job.id,seq:job.seq,until:Date.now()+180000,
          servedMs:Date.now()-job.startedAt}
      }
      return send(job.result)
    }
    if (path !== '/turn' || this.lock || (this.job && this.job.expires > Date.now())) return busy()
    if (typeof body.audio !== 'string' || !body.audio || body.audio.length > maxQuestion) return send({error:'Clip size'})
    this.lock = true
    const job = this.job = {id:random(),user:fingerprint,startedAt:Date.now(),expires:Date.now()+150000,
      stream:body.stream===true, continuous:body.stream===true && body.continuous===true,
      adaptive:body.adaptive===true,
      early:body.early===true && body.stream===true && body.continuous===true && body.growing===true,
      growing:body.stream===true && body.continuous===true && body.growing===true,
      progress:{publishedMs:0,returnedMs:0,publishedParts:0,polls:0,emptyPolls:0},
      clips:[], queued:0, next:0}
    if (job.stream) job.changed=new Promise(resolve=>{job.wake=resolve})
    job.pending = this.run(job,current,body.audio)
    this.ctx.waitUntil(job.pending)
    return send({id:job.id})
  }

  async updatePicture(current, installed, diagnostic={}, edge=176, fresh=false, storedOnly=false, theme=false) {
    const slot = edge===224 ? 'largePicture' : 'picture'
    // Only the paired identity may choose a cache key. Neither a phone
    // revision nor an object listing can select an outfit.
    const {key} = await this.invoke(current,{portrait:true})
    if (!keyPattern.test(key)) return null
    const direct = await digest('watch-sheet-v4-muse-'+edge+'/'+key)
    const fallback = await digest('watch-sheet-v4-pack-'+edge+'/'+key)
    const bucket = this.env.PACKS
    let id = direct
    const previous=this[slot]
    if (!fresh && !storedOnly) {
      if (!theme && installed===direct) return direct
      if (previous?.id===direct && previous.expires>Date.now()) {
        diagnostic.source='memory'
        return direct
      }
    }
    let sheet = fresh && !storedOnly ? null : await loadSheet(bucket,direct,edge)
    if (sheet) diagnostic.source='R2'
    else if (storedOnly) {
      diagnostic.avatar='cache miss'
      return null
    } else {
      diagnostic.avatar='clip pending'
      let result
      try { result=await this.invoke(current,{portrait:true,idleKey:key,edge}) }
      catch { diagnostic.avatar='download unavailable' }
      if (result?.error==='Outfit changed') {
        diagnostic.avatar='revision changed'
        return null
      }
      sheet=converted(edge,result)
      if (sheet) {
        diagnostic.source='Muse'
        diagnostic.saved=await storeSheet(bucket,direct,sheet)
      } else {
        // A direct sheet already delivered to this watch must never be
        // replaced by a lower-resolution copy during a transient outage.
        if (result?.error==='No idle clip') diagnostic.avatar='Muse rendering'
        if (result?.error==='Clip unavailable') diagnostic.avatar='download unavailable'
        if (result?.error==='Portrait timeout') diagnostic.avatar='conversion timed out'
        if (result?.error==='Invalid portrait') diagnostic.avatar='invalid clip'
        if (installed===direct || (fresh && previous?.id===direct)) return null
        id=fallback
        if (!fresh && previous?.id===fallback && previous.expires>Date.now()) {
          diagnostic.source='ESP32 memory'
          return fallback
        }
        const file = await bucket.get('v1/idle/v2/'+key+'/clip-0.mav')
        if (!file || file.size>1048576) { await file?.body?.cancel(); return null }
        const data = new Uint8Array(await file.arrayBuffer())
        let raw=''
        for(let i=0;i<data.length;i+=8192) raw+=String.fromCharCode(...data.subarray(i,i+8192))
        const pack = await this.engine({key,idle:btoa(raw),edge})
        sheet=converted(edge,pack)
        if (!sheet) {
          diagnostic.avatar=pack.error==='Portrait timeout' ? 'conversion timed out' :
            pack.error==='Invalid portrait' ? 'invalid clip' : 'conversion failed'
          return null
        }
        diagnostic.source='ESP32'
      }
    }
    const picture = {...sheet,id,expires:Date.now()+300000}
    this[slot]=picture
    setTimeout(()=>{ if (this[slot]===picture) this[slot]=null },300000)
    return id
  }

  async engine(payload,onClip,job) {
    const controller=new AbortController()
    const abort=()=>controller.abort()
    let timer=setTimeout(abort,115000)
    if (job) {
      job.abort=abort
      if (job!==this.job) abort()
    }
    try {
      const request = new Request('http://voice/turn',{method:'POST',body:JSON.stringify(payload),
        headers:{'content-type':'application/json'},signal:controller.signal})
      const response = await getContainer(this.env.ENGINE,'watch').fetch(request)
      if (!response.ok) throw Error('Engine failed')
      return await readTurn(response,onClip && (part=>{
        if (payload.continuous) {
          clearTimeout(timer)
          timer=setTimeout(abort,45000)
        }
        onClip(part)
      }))
    } catch (error) {
      abort()
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  async invoke(current,args,onClip,job) {
    const device = await vault(this.env.VAULT,null,current)
    let result = await this.engine({...args,device},onClip,job)
    if (result.rotate) {
      Object.assign(device,result.rotate)
      await this.ctx.storage.put('device',await vault(this.env.VAULT,device))
      result = await this.engine({...args,device},onClip,job)
    }
    return result
  }

  expire(job) {
    // A slow Bluetooth transfer only needs to make progress, not finish in this window.
    const ttl=job.continuous ? 45000 : 25000
    clearTimeout(job.expiry)
    job.expires=Date.now()+ttl
    job.expiry=setTimeout(()=>{ if (this.job === job) this.job = null },ttl)
  }

  async run(job,current,audio) {
    try {
      let count=0, ms=0, encoded=0, firstClipMs, growing, seals=0
      const check=part=>{
        if (!count) growing=part.growing===true
        if ((growing && !job.growing) || growing!==(part.growing===true)) throw Error('Invalid stream mode')
        if (part.part!==count || typeof part.audio!=='string' || !part.audio ||
            part.audio.length>131072 || !(part.ms>0 && part.ms<=16000)) throw Error('Invalid voice clip')
        if (part.seal) {
          const {bytes,crc}=part.seal
          if (!job.early || !growing || !Number.isSafeInteger(bytes) || bytes<9 || bytes>0xffffffff ||
              !Number.isInteger(crc) || crc<0 || crc>0xffffffff || ++seals>2) throw Error('Invalid seal')
        }
        ms+=part.ms
        encoded+=part.audio.length
        if (!job.continuous && (count>=9 || ms>16000 || encoded>131104)) throw Error('Invalid voice clip')
      }
      const onClip=part=>{
        check(part)
        if (job!==this.job || job.expires<=Date.now()) throw Error('Cancelled')
        job.queued+=part.audio.length
        if (job.queued>512*1024) throw Error('Backlog full')
        job.clips.push({audio:part.audio,ms:part.ms,part:count++,more:true,...(part.seal ? {seal:part.seal} : {}),...(growing ? {growing:true} : {})})
        // Keep scalar progress even if abort discards the engine's final metrics.
        const p=job.progress
        p.lastClipMs=Date.now()-job.startedAt
        if (count===1) firstClipMs=p.firstClipMs=p.lastClipMs
        p.publishedMs=ms
        p.publishedParts=count
        if (part.seal) p.headMs=ms
        job.wake()
        job.changed=new Promise(resolve=>{job.wake=resolve})
      }
      const rate=job.growing && job.adaptive ? {replyKbps} : {}
      const result = await this.invoke(current,{audio,inputSpeed,...rate,stream:job.stream,continuous:job.continuous,growing:job.growing,...(job.early ? {early:true} : {})},job.stream ? onClip : null,job)
      if ((count || result.growing) && !result.error) check(result)
      this.last = {stage:result.stage,reason:result.reason,status:result.error || 'reply',
        timings:result.timings,firstClipMs,relayMs:Date.now()-job.startedAt}
      job.result = result.audio && result.audio.length <= 131072 ?
        {audio:result.audio,ms:result.ms,relayMs:this.last.relayMs,...(result.seal ? {seal:result.seal} : {}),...(growing ? {growing:true} : {}),...(count ? {part:count,more:false} : {})} : {error:result.error || 'No reply'}
    } catch (error) {
      this.last = {status:'Relay failed'}
      job.result = {error:error.message==='Backlog full' ? 'Watch too slow' : 'Reply interrupted'}
    } finally {
      this.lock = false
      if (job.wake) job.wake()
      job.abort=null
      if (this.job===job) this.expire(job)
      // A telemetry failure must never prevent delivery of the reply.
      try {
        const history=this.metrics()
        job.seq=history.record(job,this.last)
        this.ctx.waitUntil(history.schedule().catch(()=>{}))
      } catch (_) { /* best effort */ }
    }
  }
}
