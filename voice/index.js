import { converted, loadSheet, storeSheet } from './sheets.js'
import { TurnHistory, avatarClientActions } from './history.js'
import { Container, getContainer } from '@cloudflare/containers'
import { DurableObject } from 'cloudflare:workers'
import { random, digest, vault, hex } from './vault.js'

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
const appPaths = ['/avatar-event','/conversation','/timing','/status','/turn','/result','/avatar','/portrait']
const adminPaths = ['/admin/setup','/admin/avatar-history','/admin/metrics','/admin/pair','/admin/phone','/admin/check','/admin/test','/admin/probe']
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
  trace(origin,screen,part,action,details) {
    try {
      const history=this.metrics()
      history.avatar(origin,screen,part,action,details)
      this.ctx.waitUntil(history.schedule().catch(()=>{}))
    } catch { /* a logging failure must never block a sync */ }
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
    if (path === '/admin/avatar-history') {
      const history=this.metrics()
      const report=history.avatars()
      await history.schedule()
      return send(report)
    }
    if (path === '/admin/metrics') {
      const history=this.metrics()
      const report=history.list()
      report.progressVersion=1
      report.playbackVersion=1
      await history.schedule()
      return send(report)
    }
    if (path === '/admin/check') {
      const phone = await store.get('phone')
      // The short code becomes a full hash only when the approved phone reconnects.
      const companion=this.env?.SETUP_PROFILE==='bip-max' && !!(await store.get('companion'))
      return send({paired:!!current,linked:!!phone,confirmed:keyPattern.test(phone),companion,last:this.last,
        setupProfile:this.env?.SETUP_PROFILE==='bip-max'?'bip-max':'active',avatarProtocol:2,lastKnownChecks:true,retryTimers:true,active:!!(this.lock || this.job?.expires>Date.now() || this.chat?.until>Date.now() ||
          this.uploading || this.upload?.until>Date.now() || this.preparing || this.prepared?.until>Date.now() || this.refresh || this.largeRefresh || this.motionRefresh || this.poseDownload)})
    }
    if (path === '/admin/probe') {
      if (!current || this.lock) return busy()
      this.lock = true
      try {
        const options = await req.json()
        if (options.reload) {
          if (this.chat?.until>Date.now()) return busy()
          // No call is active. An older PID 1 may ignore SIGTERM during rollout.
          const engine = getContainer(this.env.ENGINE,'watch')
          if (this.job && this.job.expires>Date.now()) return busy()
          if ((await this.engine({health:true})).version !== 38) {
            await engine.destroy()
            return send({status:'restarting'})
          }
        }
        if (options.streamTest===true && options.early===true) {
          let head=0,ms=0,seals=0,next=0,joins=0,firstBatchMs
          const accept=part=>{
            if (!part.growing || !part.audio || part.part!==next++) throw Error('Synthetic reply order')
            if (next===1) firstBatchMs=part.ms
            ms+=part.ms
            if (part.seal?.bytes && Number.isInteger(part.seal.crc)) {
              if (!seals++) head=ms
              if (part.seal.join) joins++
            }
          }
          const last=await this.engine({stream:true,streamTest:true,early:true,multi:options.multi===true,...(options.flow===1 ? {flow:1,quickHead:options.quickHead===true,smooth:options.smooth===true,joinHead:options.joinHead===true} : {}),replyKbps},accept)
          accept(last)
          return send({closedFiles:seals,...(options.smooth ? {joins} : {}),headMs:head,totalMs:ms,replyKbps:last.replyKbps,...(options.multi===true ? {firstBatchMs} : {})})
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
        if (options.seedPortrait) {
          // One-time migration for an existing private cache. No overwrite,
          // no object listing, no artwork or private identifiers in replies.
          if (this.refresh || this.largeRefresh || this.motionRefresh) return busy()
          const {idle,motion}=options.seedPortrait
          if (![idle,motion].every(id=>typeof id==='string' && keyPattern.test(id)) || idle===motion) return reject()
          if (await store.get('lastPortrait')) return send({seeded:false})
          for (const id of [idle,motion]) {
            if (!await loadSheet(this.env.PACKS,id,224)) return reject()
          }
          const owner=await this.portraitOwner(current)
          await store.put('lastPortrait',{owner,idle,motion})
          return send({seeded:true})
        }
        if (options.motion===true) {
          // An authenticated diagnostic can warm the paired poses even if
          // the idle asset has not been published or converted yet.
          const info={}
          const extra=options.extra===true
          const id=await this.updateMotion(current,null,info,true,extra)
          const sheet=extra ? this.extraPicture : this.motionPicture
          return send({ready:!!id,bytes:id ? sheet.data.byteLength : 0,...info})
        }
        if (options.avatar === true) {
          // Exercise the same lookup and conversion without exposing the revision or image.
          const diagnostic = {avatar:'identity unavailable'}
          const edge = options.edge===224 ? 224 : 176
          const id = await this.updatePicture(current,null,diagnostic,edge,options.fresh===true,options.storedOnly===true)
          const pic = edge===224 ? this.largePicture : this.picture
          if (options.outfitInfo===true && edge===224) {
            const details=await this.outfitInfo(id)
            return send({ready:!!id,identified:!!details.outfit,lastKnown:!!diagnostic.lastKnown,breathing:details.breathing,
              motionMask:details.motionMask,extraMask:details.extraMask})
          }
          if (options.preview===true && edge===224 && id && pic?.id===id) {
            const preview=await this.previewFor(pic)
            return send({ready:!!preview,bytes:preview?.data.byteLength || 0,fullBytes:pic.data.byteLength,
              width:preview ? 224 : 0,source:diagnostic.source})
          }
          return send(id && pic?.id===id ? {avatar:'ready',wake:diagnostic.wake,bytes:pic.data.byteLength,source:diagnostic.source,saved:diagnostic.saved,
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
    const lab=this.env?.SETUP_PROFILE==='bip-max'
    if (path==='/admin/setup') {
      // Only a local administrator opens a five-minute comparison window.
      // The first candidate is pinned until it is accepted or dismissed.
      if (!lab) return reject()
      const existing=await store.get('phone')
      if (this.lock) return busy()
      if (body.step==='removeCompanion') {
        if (this.job || this.chat) return busy()
        this.setup=null
        await store.delete('companion')
        return send({ok:true})
      }
      // A separate, explicit admin window is required for a second app.
      // Never replace the primary phone, even for a simultaneous request.
      const extra=body.step==='addCompanion'
      if (body.step==='open' || extra) {
        if (extra ? (!current || !keyPattern.test(existing) || await store.get('companion')) : !!existing) return busy()
        if (this.lock) return busy()
        this.setup={extra,id:random(),until:Date.now()+300000}
        return send({id:this.setup.id})
      }
      const window=this.setup
      if (!window || body.id!==window.id || Date.now()>=window.until) return reject()
      if (body.step==='close') { this.setup=null;return send({ok:true}) }
      const code=window.phone?.slice(0,12)
      if (body.step==='poll') return send({code})
      if (body.step!=='approve' || !code || code!==body.code) return reject()
      this.setup=null
      this.lock=true
      try {
        const slot=window.extra?'companion':'phone'
        if (await store.get(slot) || (window.extra && (!current || !existing || window.phone===existing))) return busy()
        await store.put(slot,window.phone)
        return send({ok:true})
      } finally { this.lock=false }
    }
    if (path === '/admin/phone') {
      if (lab) return reject()
      if (!codePattern.test(body.code) || this.lock) return busy()
      if (this.chat) this.endChat(this.chat.id)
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
    const primary=await store.get('phone')
    const secondary=lab && primary && primary!==fingerprint && await store.get('companion')===fingerprint
    const phoneSlot=secondary?'companion':'phone'
    const allowed=secondary?fingerprint:primary
    if (path === '/conversation') {
      if (!current || allowed!==fingerprint || !this.chat || this.chat.user!==fingerprint ||
          this.chat.id!==body.id || !['ready','speak','done'].includes(body.action)) return reject()
      if (body.action==='done') this.chat=null
      const status=await this.engine({chatKey:body.id,chatControl:body.action})
      return send({ok:status.ok===true})
    }
    if (path === '/timing') {
      // Independent one-shot slots allow a late player transition or
      // reordered reports. Both require the same live delivery receipt.
      const receipt=this.receipt
      if (!current || allowed!==fingerprint || !receipt || receipt.user!==fingerprint ||
          receipt.job!==body.id || receipt.until<=Date.now()) return reject()
      const playing=body.playback!=null
      if (playing ? !receipt.smooth || receipt.played : receipt.reported) return reject()
      const ok=playing ? this.metrics().playback(receipt.seq,body.playback)
        : this.metrics().attach(receipt.seq,body,receipt.servedMs)
      if (ok) {
        if (playing) receipt.played=true
        else receipt.reported=true
        if (receipt.reported && (!receipt.smooth || receipt.played)) this.receipt=null
      }
      return send({ok})
    }
    if (path === '/avatar-event') {
      if (!current || allowed!==fingerprint) return reject()
      if (!avatarClientActions.includes(body.action)) return reject()
      this.trace(body.origin,body.screen,body.part,body.action,body)
      return send({ok:true})
    }
    if (path === '/avatar' || path === '/portrait') {
      // Never authorise an image from a short link code. The client cannot choose an R2 key.
      if (!current || allowed !== fingerprint) return reject()
      if (path === '/portrait') {
        const revision = req.headers.get('X-Muse-Revision')
        const pic = [this.picture,this.largePicture,this.previewPicture,this.motionPicture,this.extraPicture].find(item=>item && item.id===revision)
        const valid=pic && pic.expires>Date.now()
        const part=!pic ? null : pic===this.previewPicture ? 'preview' : pic===this.motionPicture ? 'motion' :
          pic===this.extraPicture ? 'extra' : 'muse'
        this.trace(req.headers.get('X-Muse-Origin'),req.headers.get('X-Muse-Screen'),part,
          valid ? 'download' : 'expired',valid ? {bytes:pic.data.byteLength} : {})
        if (!valid) return reject()
        return new Response(pic.data, {headers:{'content-type':'image/png','cache-control':'private, no-store'}})
      }
      const part=body.motion===true ? (body.extra===true ? 'extra' : 'motion') : 'muse'
      const log=action=>this.trace(body.origin,body.screen,part,action)
      log('lookup')
      if (this.lock) { log('busy'); return busy() }
      if (body.motion===true) {
        if (!keyPattern.test(body.parent) || this.motionRefresh) { log('busy'); return busy() }
        const extra=body.extra===true, info={}
        this.motionRefresh=this.updateMotion(current,body.parent,info,false,extra).finally(()=>{ this.motionRefresh=null })
        const revision=await this.motionRefresh
        if (await store.get(phoneSlot) !== fingerprint) return reject()
        log(revision ? 'ready' : 'pending')
        return send({revision,motion:true,edge:224,...(extra ? {extra:true,mask:info.motionMask} : {})})
      }
      const edge = body.edge===224 ? 224 : 176
      const pending = edge===224 ? 'largeRefresh' : 'refresh'
      if (!this[pending]) {
        const info={}
        this[pending]=this.updatePicture(current,body.revision,info,edge,false,false,body.theme===true)
          .then(id=>({id,lastKnown:!!info.lastKnown})).finally(()=>{ this[pending]=null })
      }
      const {id,lastKnown}=await this[pending]
      const pic = edge===224 ? this.largePicture : this.picture
      if (await store.get(phoneSlot) !== fingerprint) return reject()
      let extra
      if (body.extras===true && edge===224 && id) {
        const saved=await store.get('lastPortrait')
        if (saved && [saved.idle,saved.pack,saved.still].includes(id) && keyPattern.test(saved.extra)) extra=saved.extra
      }
      let preview
      if (body.preview===true && edge===224 && id && pic?.id===id &&
          (id!==body.revision || body.test===true)) {
        preview=(await this.previewFor(pic))?.id
        if (await store.get(phoneSlot) !== fingerprint) return reject()
      }
      const details=body.outfitInfo===true && edge===224 ? await this.outfitInfo(id) : {}
      if (body.outfitInfo===true && lastKnown) details.lastKnown=true
      if (await store.get(phoneSlot)!==fingerprint) return reject()
      log(!id ? 'pending' : preview ? 'previewReady' : id===body.revision ? 'current' : 'ready')
      return send({revision:id,extra,preview,...details,edge:edge===224 ? edge : undefined,palette:body.theme===true && pic?.id===id ? pic.palette : undefined})
    }
    if (lab && path==='/status' && body.setup===true) {
      if (allowed===fingerprint) return send({step:current?'ready':'muse'})
      const window=this.setup
      if (allowed && !(window?.extra && Date.now()<window.until)) return send({step:'other'})
      if (!window || Date.now()>=window.until) return send({step:'computer'})
      if (!window.phone) window.phone=fingerprint
      return window.phone===fingerprint ? send({step:'compare',code}) : send({step:'other'})
    }
    if (allowed !== fingerprint && allowed !== code) return send({code})
    if (allowed === code) await store.put('phone',fingerprint)
    if (!current) return send({error:'Pair Muse'})
    if (path === '/status') {
      // Only an explicit recording preflight can prepare an unregistered
      // media link. A normal status check still sends only a health probe.
      const now=Date.now()
      if (!lab && Number.isInteger(body.upload) && body.upload>=0 && body.upload<=0xffffffff &&
          allowed===fingerprint && !this.lock && !this.job && !this.chat && !this.uploading &&
          (!this.uploadAfter || now>=this.uploadAfter)) {
        // This post-Stop lookup is independent of the speculative recording
        // hint. Neither can register, submit audio or renew credentials.
        const ticket=this.prepared?.user===fingerprint && this.prepared.until>now ?
          this.prepared.ticket : random()
        const entry={ticket,user:fingerprint,id:body.upload,lease:random(),
          revision:hex(current.iv),until:now+8000}
        this.upload=entry
        this.uploadAfter=now+3000
        this.uploading=vault(this.env.VAULT,null,current).then(device=>{
          if (this.upload!==entry || this.lock || this.chat || this.job || Date.now()>=entry.until) return
          const {node_id,noise_host,vm_id,api_url_v2,access_token}=device
          return this.engine({prepare:true,ticket,lease:entry.lease,
            device:{node_id,noise_host,vm_id,api_url_v2,access_token}})
        }).catch(()=>{}).finally(()=>{this.uploading=null})
        this.ctx.waitUntil(this.uploading)
      } else if (body.prepare===1 && allowed===fingerprint && !this.lock && !this.job &&
          !this.chat && !this.preparing && (!this.prepareAfter || now>=this.prepareAfter)) {
        const ticket=random()
        this.prepared={ticket,user:fingerprint,until:now+35000}
        this.prepareAfter=now+8000
        this.warmAfter=now+45000
        // Never rotate credentials or start a call speculatively. The
        // actual turn independently checks the lease and VM again.
        this.preparing=vault(this.env.VAULT,null,current).then(device=>{
          if (this.job || this.lock || this.chat || this.prepared?.ticket!==ticket) return
          const {node_id,noise_host,vm_id,api_url_v2,access_token}=device
          return this.engine({prepare:true,ticket,device:{node_id,noise_host,vm_id,api_url_v2,access_token}})
        }).catch(()=>{}).finally(()=>{this.preparing=null})
        this.ctx.waitUntil(this.preparing)
      } else if (allowed===fingerprint && !this.lock && !this.job && !this.warming &&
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
        if (job.chat) this.endChat(job.id)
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
      if (job.seq && (job.result.audio || job.result.finished)) {
        this.receipt={user:fingerprint,job:job.id,seq:job.seq,smooth:job.smooth,until:Date.now()+180000,
          servedMs:Date.now()-job.startedAt}
      }
      return send(job.result)
    }
    if (path !== '/turn' || this.lock || (this.job && this.job.expires > Date.now())) return busy()
    if (typeof body.audio !== 'string' || !body.audio || body.audio.length > maxQuestion) return send({error:'Clip size'})
    this.lock = true
    const chat=body.chat===true && body.early===true && body.multi===true &&
      body.stream===true && body.continuous===true && body.growing===true
    if (body.previous!=null && (!chat || !this.chat || this.chat.user!==fingerprint ||
        this.chat.id!==body.previous || this.chat.until<=Date.now())) {
      this.lock=false
      return send({error:'Chat ended'})
    }
    if (!body.previous && this.chat) this.endChat(this.chat.id)
    const upload=this.upload
    this.upload=null
    const match=upload && body.flow===1 && body.multi===true && !body.previous &&
      upload.user===fingerprint && upload.id===body.upload && upload.until>Date.now() &&
      upload.revision===hex(current.iv)
    const lease=match ? upload.lease : undefined
    const ticket=match ? upload.ticket : body.flow===1 && !body.previous && this.prepared?.user===fingerprint &&
      this.prepared.until>Date.now() ? this.prepared.ticket : undefined
    this.prepared=null
    const job = this.job = {id:random(),user:fingerprint,ticket,lease,chat,previous:body.previous,startedAt:Date.now(),expires:Date.now()+150000,
      stream:body.stream===true, continuous:body.stream===true && body.continuous===true,
      flow:body.flow===1 && body.multi===true, quickHead:body.quickHead===true, smooth:this.env?.SETUP_PROFILE!=='bip-max' && body.smooth===true,
      joinHead:body.joinHead===true, adaptive:body.adaptive===true,
      multi:body.multi===true && body.early===true && body.stream===true && body.continuous===true && body.growing===true,
      early:body.early===true && body.stream===true && body.continuous===true && body.growing===true,
      growing:body.stream===true && body.continuous===true && body.growing===true,
      progress:{publishedMs:0,returnedMs:0,publishedParts:0,polls:0,emptyPolls:0},
      clips:[], queued:0, next:0}
    if (job.stream) job.changed=new Promise(resolve=>{job.wake=resolve})
    if (chat) this.chat={id:job.id,user:fingerprint,until:Date.now()+300000}
    job.pending = this.run(job,current,body.audio)
    this.ctx.waitUntil(job.pending)
    return send({id:job.id,...(chat?{chat:true}:{})})
  }

  endChat(id) {
    if (this.chat?.id!==id) return
    this.chat=null
    this.ctx.waitUntil(this.engine({chatKey:id,chatControl:'done'}).catch(()=>{}))
  }

  async wakePortrait(current) {
    // This room has one immutable pairing. Persist only the rate limit, so
    // a sleeping container or a cold Worker cannot clear a Muse backoff.
    const store=this.ctx.storage
    const hold=await store.get('portraitWake')
    if (hold?.until>Date.now()) return 'cooldown'
    await store.put('portraitWake',{until:Date.now()+30000,backoff:hold?.backoff || 0})
    const {wakeStatus:status,retryAfter}=await this.invoke(current,{portrait:true,wakePortrait:true})
    const accepted=status>=200 && status<300
    const refused=[401,403,404].includes(status)
    let backoff=accepted || refused ? 0 : hold?.backoff || 0
    let wait=refused ? 600 : 30
    if (status===429 || status===503) {
      backoff=Math.min(3600,(backoff || 30)*2)
      wait=Number.isFinite(retryAfter) ? Math.max(30,retryAfter) : backoff
    }
    await store.put('portraitWake',{until:Date.now()+wait*1000,backoff})
    if (!accepted) return refused ? 'refused' : wait>30 ? 'limited' : 'unavailable'
    await new Promise(resolve=>setTimeout(resolve,3500))
    return 'accepted'
  }

  async portraitKey(current,info,allowWake=true,assets={}) {
    let result=await this.invoke(current,{portrait:true})
    if (result.reason==='unreachable' && allowWake) {
      if (!this.wakingPortrait) {
        this.wakingPortrait=this.wakePortrait(current).finally(()=>{ this.wakingPortrait=null })
      }
      info.wake=await this.wakingPortrait
      if (info.wake==='accepted') result=await this.invoke(current,{portrait:true})
    }
    if (!keyPattern.test(result.key)) {
      if (result.reason==='unreachable') info.avatar='Muse unreachable'
      if (result.reason==='lookup') info.avatar='lookup unavailable'
      return null
    }
    assets.hasIdle=result.hasIdle
    assets.mask=result.motionMask
    assets.extraMask=Number.isInteger(result.extraMask) && result.extraMask>0 && result.extraMask<=7 ? result.extraMask : 0
    return result.key
  }

  async portraitOwner(current) {
    const device=await vault(this.env.VAULT,null,current)
    return digest(JSON.stringify(['portrait-v1',device.node_id,device.vm_id]))
  }

  // Only the authenticated current sheet can carry this pairing-scoped
  // identity. A still, a movie and partial pose sets name the same outfit.
  async outfitInfo(id) {
    if (!keyPattern.test(id)) return {}
    const saved=await this.ctx.storage.get('lastPortrait')
    if (!saved || !keyPattern.test(saved.outfit) ||
        ![saved.idle,saved.still,saved.pack].includes(id)) return {}
    return {outfit:saved.outfit,breathing:id===saved.still,motionRevision:saved.motion,
      motionMask:saved.mask,extraMask:saved.extraMask}
  }

  portraitSequence=0
  lastConfirmed=0
  async watchOutfit(current,info,liveOnly=false,storedOnly=false) {
    const sequence=++this.portraitSequence
    const assets={}
    const key=await this.portraitKey(current,info,!storedOnly,assets)
    const store=this.ctx.storage
    if (!key) {
      // Only the transport failure after a successful device/VM lease
      // check qualifies. Never trust a revision supplied by the phone.
      if (liveOnly || storedOnly || info.avatar!=='Muse unreachable') return null
      const saved=await store.get('lastPortrait')
      if (!saved || saved.owner!==await this.portraitOwner(current) ||
          !keyPattern.test(saved.idle) || !keyPattern.test(saved.motion)) return null
      info.lastKnown=true
      return {idle:saved.idle,motion:saved.motion,pack:saved.pack,still:saved.still,mask:saved.mask,extra:saved.extra,extraMask:saved.extraMask}
    }
    // Old clients stop asking for poses once installed. A single published
    // pose has its own revision so the complete pair upgrades automatically.
    const {mask,extraMask}=assets
    const extra=extraMask ? await digest('watch-extra-v1/'+key+'/'+extraMask) : null
    const variant=mask===1 || mask===2 ? key+'/pose-'+mask : key
    const [idle,motion,pack,still]=await Promise.all([digest('watch-sheet-v4-muse-224/'+variant),
      digest('watch-motion-v1/'+variant),digest('watch-sheet-v4-pack-224/'+variant),
      digest('watch-breath-v1/'+variant)])
    if (!storedOnly) {
      const owner=await this.portraitOwner(current)
      const outfit=await digest('watch-outfit-v1/'+owner+'/'+key)
      const saved=await store.get('lastPortrait')
      // Remember the identity before conversion, even if its new sheet is
      // pending. A slower earlier lookup must not restore an old outfit.
      if (sequence<this.lastConfirmed) return null
      this.lastConfirmed=sequence
      if (saved?.owner!==owner || saved.outfit!==outfit || saved.idle!==idle || saved.motion!==motion || saved.pack!==pack ||
          saved.still!==still || saved.mask!==mask || saved.extra!==extra)
        await store.put('lastPortrait',{owner,outfit,idle,motion,pack,still,mask,extra,extraMask})
    }
    return {key,idle,motion,pack,still,extra,...assets}
  }

  async updateMotion(current,parent,info={},admin=false,extra=false) {
    let outfit=await this.watchOutfit(current,info)
    if (!outfit || (!admin && (!keyPattern.test(parent) ||
        ![outfit.idle,outfit.pack,outfit.still].includes(parent)))) return null
    if (extra) {
      if (!outfit.extraMask || !keyPattern.test(outfit.extra)) { info.missing=true; return null }
      outfit={...outfit,mask:outfit.extraMask,motion:outfit.extra,extras:true}
    }
    if (outfit.mask===0) { info.missing=true; return null }
    if (outfit.mask!=null) info.motionMask=outfit.mask
    const id=outfit.motion
    const sheet=this.poseDownload?.id===id ? await this.poseDownload.work :
      await this.motionAssets(current,outfit,info)
    if (!sheet) return null
    this[extra ? 'extraPicture' : 'motionPicture']={...sheet,id,expires:Date.now()+600000}
    return id
  }

  async motionAssets(current,outfit,info) {
    const {key,motion:id}=outfit
    const bucket=this.env.PACKS
    let sheet=await loadSheet(bucket,id,224)
    if (sheet) {
      info.source=key ? 'R2' : 'Last known'
      delete info.avatar
    } else {
      if (!key) return null
      const result=await this.invoke(current,{portrait:true,edge:224,idleKey:key,motion:true,...(outfit.extras ? {extra:true} : {})})
      sheet=converted(224,result)
      if (!sheet) {
        info.missing=result?.error==='No motion clips'
        return null
      }
      if (result.motionMask!=null && result.motionMask!==outfit.mask) {
        // A reference appeared/disappeared or one download failed. Do not
        // permanently install a partial response as the complete pair.
        info.incomplete=true
        return null
      }
      info.source='Muse'
      info.saved=await storeSheet(bucket,id,sheet)
    }
    return sheet
  }

  // Download independently while the phone handles the new outfit.
  // Only an authenticated request with a verified parent can publish a file.
  preparePoses(current,outfit) {
    if (!outfit.mask || this.lock || this.motionRefresh || this.poseDownload ||
        (this.motionPicture?.id===outfit.motion && this.motionPicture.expires>Date.now())) return
    const pending={id:outfit.motion}
    this.poseDownload=pending
    pending.work=this.motionAssets(current,outfit,{}).catch(()=>null)
      .finally(()=>{this.poseDownload=null})
    this.ctx.waitUntil(pending.work)
  }

  async breathingPicture(current,outfit,diagnostic,fresh,storedOnly) {
    const {key,still:id}=outfit
    if (!keyPattern.test(id)) return null
    const previous=this.largePicture
    const bucket=this.env.PACKS
    let sheet=!fresh && !storedOnly && previous?.id===id && previous.expires>Date.now()
      ? previous : null
    if (!sheet && (!fresh || storedOnly)) sheet=await loadSheet(bucket,id,224)
    if (sheet) diagnostic.source=key ? 'Breathing cache' : 'Last known still'
    else {
      if (!key || storedOnly) return null
      const result=await this.invoke(current,{portrait:true,edge:224,idleKey:key,still:true})
      sheet=converted(224,result)
      if (!sheet) {
        diagnostic.avatar=result?.error==='Outfit changed' ? 'revision changed' :
          result?.error==='Invalid portrait' ? 'invalid still' : 'still unavailable'
        return null
      }
      diagnostic.source='Breathing still'
      diagnostic.saved=await storeSheet(bucket,id,sheet)
    }
    if (sheet!==previous) this.publishPicture('largePicture',sheet,id)
    return id
  }

  async previewFor(pic) {
    // Derived privately from this exact sheet. A preview failure leaves the
    // normal download usable, including on mixed-version rollouts.
    try {
      const id=await digest('watch-preview-224-v1/'+pic.id)
      if (this.previewPicture?.id===id && this.previewPicture.expires>Date.now())
        return this.previewPicture
      const bucket=this.env.PACKS
      let sheet=await loadSheet(bucket,id,'preview')
      if (!sheet) {
        let raw=''
        for (let i=0;i<pic.data.length;i+=8192) raw+=String.fromCharCode(...pic.data.subarray(i,i+8192))
        sheet=converted('preview',await this.engine({previewFrame:btoa(raw)}))
        if (!sheet) return null
        await storeSheet(bucket,id,sheet)
      }
      this.publishPicture('previewPicture',sheet,id)
      return this.previewPicture
    } catch { return null }
  }

  publishPicture(slot,sheet,id) {
    const picture={...sheet,id,expires:Date.now()+300000}
    this[slot]=picture
    setTimeout(()=>{ if (this[slot]===picture) this[slot]=null },300000)
  }

  async updatePicture(current, installed, diagnostic={}, edge=176, fresh=false, storedOnly=false, theme=false) {
    const slot = edge===224 ? 'largePicture' : 'picture'
    // The linked watch uses 224px. Legacy sheets still require a live identity.
    const outfit=edge===224 ? await this.watchOutfit(current,diagnostic,fresh,storedOnly) : null
    const key=edge===224 ? outfit?.key : await this.portraitKey(current,diagnostic,!storedOnly)
    if (!key && !outfit) return null
    const direct=outfit?.idle || await digest('watch-sheet-v4-muse-'+edge+'/'+key)
    const fallback=outfit ? outfit.pack : await digest('watch-sheet-v4-pack-'+edge+'/'+key)
    if (outfit?.key && !fresh && !storedOnly && installed!==direct && installed!==fallback &&
        installed!==outfit.still) this.preparePoses(current,outfit)
    const bucket = this.env.PACKS
    let id = direct
    const previous=this[slot]
    if (key && !fresh && !storedOnly) {
      if (!theme && installed===direct) return direct
      if (previous?.id===direct && previous.expires>Date.now()) {
        diagnostic.source='memory'
        return direct
      }
    }
    let sheet = fresh && !storedOnly ? null : await loadSheet(bucket,direct,edge)
    if (!key) {
      if (!sheet && installed!==direct && keyPattern.test(fallback)) {
        id=fallback
        sheet=await loadSheet(bucket,id,edge)
      }
      if (!sheet) return installed===direct || installed===fallback ? null :
        this.breathingPicture(current,outfit,diagnostic,false,true)
      diagnostic.source='Last known'
    } else if (sheet) diagnostic.source='R2'
    else if (outfit?.hasIdle===false && installed!==direct && installed!==fallback) {
      if (storedOnly) diagnostic.avatar='cache miss'
      return this.breathingPicture(current,outfit,diagnostic,fresh,storedOnly)
    } else if (storedOnly) {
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
        if (result?.error==='No idle clip') diagnostic.avatar='idle clip unavailable'
        if (result?.error==='Identity unavailable') diagnostic.avatar='identity recheck failed'
        if (result?.error==='Invalid idle reference') diagnostic.avatar='invalid idle reference'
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
        if (!file || file.size>1048576) {
          await file?.body?.cancel()
          if (outfit?.hasIdle===true && installed!==fallback && !fresh &&
              ['No idle clip','Clip unavailable','Invalid portrait','Portrait timeout'].includes(result?.error))
            return this.breathingPicture(current,outfit,diagnostic,false,false)
          return null
        }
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
    this.publishPicture(slot,sheet,id)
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

  async renewAccess(stale,legacy) {
    const store=this.ctx.storage
    const latest=await vault(this.env.VAULT,null,await store.get('device'))
    if (latest.node_id!==stale.node_id || latest.vm_id!==stale.vm_id) return {error:'Pairing changed'}
    // A delayed 401 may be for the previous login. Do not spend the
    // replacement refresh token a second time.
    if (latest.access_token!==stale.access_token || latest.refresh_token!==stale.refresh_token)
      return {device:latest}
    // A v29 container can already have rotated the token during rollout.
    const answer=legacy || await this.engine({device:latest,renewOnly:true})
    const {access_token,refresh_token}=answer.rotate || {}
    if (![access_token,refresh_token].every(v=>typeof v==='string' && v.length))
      return {error:answer.error==='Pair Muse again' ? answer.error : 'Refresh failed'}
    const device={...latest,access_token,refresh_token}
    await store.put('device',await vault(this.env.VAULT,device))
    return {device}
  }

  async invoke(current,args,onClip,job) {
    const device=await vault(this.env.VAULT,null,current)
    const result=await this.engine({...args,device},onClip,job)
    if (!result.renew && !result.rotate) return result
    // A renewal is independent of an individual phone disconnect. No audio
    // is admitted before the lease check, so this lookup can be retried once.
    if (!this.renewing) {
      this.renewing=this.renewAccess(device,result.rotate ? result : null)
        .finally(()=>{this.renewing=null})
    }
    const next=await this.renewing
    if (!next.device) return {error:next.error,reason:'lookup'}
    if (device.node_id!==next.device.node_id || device.vm_id!==next.device.vm_id)
      return {error:'Pairing changed',reason:'lookup'}
    if (job && (this.job!==job || job.cancelled)) return {error:'Reply interrupted'}
    const retry=await this.engine({...args,lease:undefined,device:next.device},onClip,job)
    return retry.renew || retry.rotate ? {error:'Refresh failed',reason:'lookup'} : retry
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
      let count=0, ms=0, encoded=0, firstClipMs, growing, seals=0, closed=false
      const check=part=>{
        if (!count) growing=part.growing===true
        if ((growing && !job.growing) || growing!==(part.growing===true)) throw Error('Invalid stream mode')
        if (part.part!==count || typeof part.audio!=='string' || !part.audio ||
            part.audio.length>131072 || !(part.ms>0 && part.ms<=16000)) throw Error('Invalid voice clip')
        closed=part.seal?.response===true
        if (part.seal) {
          const {bytes,crc}=part.seal
          if (!job.early || !growing || !Number.isSafeInteger(bytes) || bytes<9 || bytes>0xffffffff ||
              !Number.isInteger(crc) || crc<0 || crc>0xffffffff || (closed && !job.multi) || (!job.multi && ++seals>2)) throw Error('Invalid seal')
        }
        ms+=part.ms
        encoded+=part.audio.length
        if (!job.continuous && (count>=9 || ms>16000 || encoded>131104)) throw Error('Invalid voice clip')
      }
      const noteSeal=(part,at)=>{
        const p=job.progress
        if (!part.seal) return
        if (p.headMs==null) {
          p.headMs=ms
          p.headReadyMs=at
        } else if (p.secondMs==null) {
          p.secondMs=ms-p.headMs
          p.secondReadyMs=at
        }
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
        if (count===1) {
          firstClipMs=p.firstClipMs=p.lastClipMs
          p.firstBatchMs=part.ms
        }
        p.publishedMs=ms
        p.publishedParts=count
        noteSeal(part,p.lastClipMs)
        job.wake()
        job.changed=new Promise(resolve=>{job.wake=resolve})
      }
      const rate=job.growing && job.adaptive ? {replyKbps} : {}
      const options={audio,inputSpeed,...(job.flow && job.multi ? {flow:1,ticket:job.ticket,...(job.quickHead ? {quickHead:true,...(job.smooth ? {smooth:true,...(job.joinHead ? {joinHead:true} : {})} : {})} : {}),...(job.lease ? {lease:job.lease} : {})} : {}),...rate,...(job.chat?{chatKey:job.id,previous:job.previous}:{}),stream:job.stream,continuous:job.continuous,growing:job.growing,...(job.early ? {early:true} : {}),...(job.multi ? {multi:true} : {})}
      const result=job.previous ? await this.engine(options,onClip,job)
        : await this.invoke(current,options,job.stream ? onClip : null,job)
      if (result.finished===true) {
        if (!job.multi || !closed || result.part!==count || !result.growing || result.error || result.audio)
          throw Error('Invalid completion')
      } else if ((count || result.growing) && !result.error) {
        check(result)
        if (job.multi && !result.seal) throw Error('Missing seal')
        if (job.stream) noteSeal(result,Date.now()-job.startedAt)
      }
      this.last = {stage:result.stage,reason:result.reason,status:result.error || 'reply',
        timings:result.timings,firstClipMs,relayMs:Date.now()-job.startedAt}
      job.result = result.finished===true ?
        {finished:true,part:count,growing:true,relayMs:this.last.relayMs} : result.audio && result.audio.length <= 131072 ?
        {audio:result.audio,ms:result.ms,relayMs:this.last.relayMs,...(result.seal ? {seal:result.seal} : {}),...(growing ? {growing:true} : {}),...(count ? {part:count,more:false} : {})} : {error:result.error || 'No reply'}
      // Only the final response carries a cue. Keep it out of timing history.
      if (result.followUp===true && job.growing && !job.result.error) job.result.followUp=true
    } catch (error) {
      this.last = {status:'Relay failed'}
      job.result = {error:error.message==='Backlog full' ? 'Watch too slow' : 'Reply interrupted'}
    } finally {
      this.lock = false
      if (job.chat && (job.cancelled || job.result?.error)) this.endChat(job.id)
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
