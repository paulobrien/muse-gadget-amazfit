import { relay } from './relay.js'
import { BaseSideService } from '@zeppos/zml/base-side'
import { echo } from '../lib/packet'

AppSideService(BaseSideService({
  onRequest(data, reply) {
    if (data && data.op) {
      relay(data).then(result => reply(null,result)).catch(() => reply(null,{error:'Phone offline'}))
      return
    }
    const response = echo(data)
    if (!response) return reply({ message: 'Invalid Muse Mic packet' })
    reply(null, response, { dataType: 'bin' })
  }
}))
