import { BaseSideService } from '@zeppos/zml/base-side'
import { echo } from '../lib/packet'

AppSideService(BaseSideService({
  onRequest(data, reply) {
    const response = echo(data)
    if (!response) return reply({ message: 'Invalid Muse Mic packet' })
    reply(null, response, { dataType: 'bin' })
  }
}))
