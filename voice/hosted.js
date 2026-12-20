// This entry point is exclusive to the Deploy to Cloudflare template.
// Existing personal deployments retain index.js and their original key bindings.
import relay, {Room as RelayRoom, Voice} from './index.js'
import {digest} from './vault.js'
export {Voice}

function credentials(env) {
  const value=env.RELAY_KEYS
  if (typeof value!=='string' || !/^[a-f0-9]{128}$/.test(value)) return null
  const ADMIN=value.slice(0,64), VAULT=value.slice(64)
  if (ADMIN===VAULT || /^(.)\1+$/.test(ADMIN) || /^(.)\1+$/.test(VAULT)) return null
  return {ADMIN,VAULT}
}

export class Room extends RelayRoom {
  constructor(ctx,env) {
    const keys=credentials(env)
    if (!keys) throw Error('Configure RELAY_KEYS before pairing')
    // Use the explicit, five-minute owner comparison protocol on either watch.
    super(ctx,{SETUP_PROFILE:'bip-max',VAULT:keys.VAULT,PACKS:env.PACKS,ENGINE:env.ENGINE})
  }
}

const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}
const unavailable=()=>Response.json({error:'Relay setup incomplete'},{status:503,headers})
export default {
  async fetch(req,env) {
    const keys=credentials(env)
    if (!keys || !env.ROOM || !env.ENGINE || !env.PACKS) return unavailable()
    const url=new URL(req.url)
    if (url.protocol==='https:' && !url.search && req.method==='GET') {
      if (url.pathname==='/health') return Response.json({version:'0.4.1',service:'muse-watch-relay',
        owner:await digest(keys.ADMIN)},{headers})
      if (url.pathname==='/') return new Response(
        'Muse for Amazfit\n\nYour relay is running. Copy the address of this page into Muse settings in Zepp. Use the desktop setup tool to approve your phone. Never enter a key in Zepp.',
        {headers:{...headers,'Content-Type':'text/plain; charset=utf-8'}})
    }
    return relay.fetch(req,{ADMIN:keys.ADMIN,ROOM:env.ROOM})
  }
}
