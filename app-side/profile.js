import { listen, selectModel } from './endpoint-config.js'
import { relay } from './relay.js'
import { BaseSideService } from '@zeppos/zml/base-side'
import { phoneRequest, phoneResponse } from '../lib/audio-wire.js'
import { echo } from '../lib/packet'

export function register(model) {
  selectModel(model)
let stopListening
AppSideService(BaseSideService({
  onInit() { stopListening=listen(settings.settingsStorage,model) },
  onDestroy() { if (stopListening) stopListening() },
  onCall(data) {
    if (data && data.op==='hourly') return relay(data).catch(()=>{})
  },
  onRequest(data, reply) {
    if (data && data.op) {
      relay(data).then(result => reply(null,result)).catch(() => reply(null,{error:'Phone offline'}))
      return
    }
    const response = echo(data)
    if (response) return reply(null,response,{dataType:'bin'})
    let msg
    try { msg=phoneRequest(data) }
    catch (_) { return reply({message:'Invalid Muse packet'}) }
    relay(msg).then(result=>phoneResponse(msg,result))
      .catch(()=>phoneResponse(msg,{error:'Phone offline'}))
      .then(packet=>reply(null,packet,{dataType:'bin'}))
  }
}))
}
