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
const maxQuestion = 288 * 1024 / 3 * 4 // base64 bytes
const appPaths = ['/status','/turn','/result','/avatar','/portrait']
const adminPaths = ['/admin/pair','/admin/phone','/admin/check','/admin/test','/admin/probe']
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

export class Room extends DurableObject {
  job = null
  lock = false
  async fetch(req) {
    const path = pathOf(req)
    const store = this.ctx.storage
    const current = await store.get('device')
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
          if ((await this.engine({health:true})).version !== 11) {
            await engine.destroy()
            return send({status:'restarting'})
          }
        }
        if (options.avatar === true) {
          // Exercise the same lookup and conversion without exposing the revision or image.
          const diagnostic = {avatar:'identity unavailable'}
          const id = await this.updatePicture(current,null,diagnostic)
          return send(id ? {avatar:'ready',bytes:this.picture.data.byteLength} : diagnostic)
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
    if (path === '/avatar' || path === '/portrait') {
      // Never authorise an image from a short link code. The client cannot choose an R2 key.
      if (!current || allowed !== fingerprint) return reject()
      if (path === '/portrait') {
        const pic = this.picture
        if (!pic || pic.expires <= Date.now() || req.headers.get('X-Muse-Revision') !== pic.id) return reject()
        return new Response(pic.data, {headers:{'content-type':'image/png','cache-control':'private, no-store'}})
      }
      if (this.lock) return busy()
      if (!this.refresh) this.refresh = this.updatePicture(current,body.revision).finally(()=>{ this.refresh=null })
      const id = await this.refresh
      if (await store.get('phone') !== fingerprint) return reject()
      return send({revision:id})
    }
    if (allowed !== fingerprint && allowed !== code) return send({code})
    if (allowed === code) await store.put('phone',fingerprint)
    if (!current) return send({error:'Pair Muse'})
    if (path === '/status') return send({ready:true})
    if (path === '/result') {
      const job = this.job
      if (!job || job.id !== body.id || job.user !== fingerprint || job.expires <= Date.now())
        return send({error:'Reply expired'})
      if (!job.result) {
        // Keep this request open briefly so a ready reply can leave immediately.
        // The watch RPC allows 12.5 seconds including the phone connection.
        let timer
        try {
          await Promise.race([job.pending, new Promise(resolve => { timer = setTimeout(resolve,3500) })])
        } finally { clearTimeout(timer) }
        if (job !== this.job || job.expires <= Date.now()) return send({error:'Reply expired'})
        if (!job.result) return send({waiting:true})
      }
      this.job = null
      return send(job.result)
    }
    if (path !== '/turn' || this.lock || (this.job && this.job.expires > Date.now())) return busy()
    if (typeof body.audio !== 'string' || !body.audio || body.audio.length > maxQuestion) return send({error:'Clip size'})
    this.lock = true
    const job = this.job = {id:random(),user:fingerprint,startedAt:Date.now(),expires:Date.now()+150000}
    job.pending = this.run(job,current,body.audio)
    this.ctx.waitUntil(job.pending)
    return send({id:job.id})
  }

  async updatePicture(current, installed, diagnostic={}) {
    // Only this VM's canonical image and revision may select a cached clip.
    // Identity lookups never rotate tokens or register another control connection.
    const {key} = await this.invoke(current,{portrait:true})
    if (!keyPattern.test(key)) return null
    const id = await digest('watch-sheet-v1/'+key)
    if (id === installed || (this.picture?.id===id && this.picture.expires>Date.now())) return id
    diagnostic.avatar='clip pending'
    const file = await this.env.PACKS.get('v1/idle/v2/'+key+'/clip-0.mav')
    if (!file || file.size > 1048576) { await file?.body?.cancel(); return null }
    const data = new Uint8Array(await file.arrayBuffer())
    let raw=''
    for(let i=0;i<data.length;i+=8192) raw+=String.fromCharCode(...data.subarray(i,i+8192))
    diagnostic.avatar='conversion failed'
    const {png} = await this.engine({key,idle:btoa(raw)})
    if (!png || png.length>1600000 || !png.startsWith('iVBOR')) return null
    const picture = {id, data:Uint8Array.from(atob(png), c=>c.charCodeAt(0)), expires:Date.now()+300000}
    this.picture=picture
    setTimeout(()=>{ if (this.picture===picture) this.picture=null },300000)
    return id
  }

  async engine(payload) {
    const request = new Request('http://voice/turn',{method:'POST',body:JSON.stringify(payload),
      headers:{'content-type':'application/json'},signal:AbortSignal.timeout(115000)})
    const response = await getContainer(this.env.ENGINE,'watch').fetch(request)
    if (!response.ok) throw Error('Engine failed')
    return response.json()
  }

  async invoke(current,args) {
    const device = await vault(this.env.VAULT,null,current)
    let result = await this.engine({...args,device})
    if (result.rotate) {
      Object.assign(device,result.rotate)
      await this.ctx.storage.put('device',await vault(this.env.VAULT,device))
      result = await this.engine({...args,device})
    }
    return result
  }

  async run(job,current,audio) {
    try {
      const result = await this.invoke(current,{audio,inputSpeed})
      this.last = {stage:result.stage,reason:result.reason,status:result.error || 'reply',
        timings:result.timings,relayMs:Date.now()-job.startedAt}
      job.result = result.audio && result.audio.length <= 131072 ?
        {audio:result.audio,ms:result.ms,relayMs:this.last.relayMs} : {error:result.error || 'No reply'}
    } catch {
      this.last = {status:'Relay failed'}
      job.result = {error:'Relay failed'}
    } finally {
      this.lock = false
      job.expires = Date.now()+25000
      setTimeout(()=>{ if (this.job === job) this.job = null },25000)
    }
  }
}
