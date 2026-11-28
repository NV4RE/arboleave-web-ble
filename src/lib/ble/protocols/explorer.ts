/**
 * Fallback for unknown scales: subscribes to every notify/indicate characteristic
 * the browser lets us see and logs the raw bytes, so a new protocol can be
 * reverse-engineered from the packet log.
 */
import type { ScaleProtocol } from '../types'
import { createQueue, shortUuid, toBytes } from '../util'

export const explorerProtocol: ScaleProtocol = {
  id: 'explorer',
  name: 'Unknown scale (raw explorer)',

  matches() {
    return true
  },

  async start(server, ctx) {
    const queue = createQueue()
    const services = await server.getPrimaryServices()
    for (const svc of services) {
      ctx.log('info', `service ${shortUuid(svc.uuid)}`)
      const chars = await svc.getCharacteristics().catch(() => [])
      for (const ch of chars) {
        const p = ch.properties
        const props = [
          p.read && 'read',
          p.write && 'write',
          p.writeWithoutResponse && 'writeNoResp',
          p.notify && 'notify',
          p.indicate && 'indicate',
        ]
          .filter(Boolean)
          .join(',')
        ctx.log('info', `  char ${shortUuid(ch.uuid)} [${props}]`)
        if (p.read) {
          const v = await queue(() => ch.readValue()).catch(() => null)
          if (v) ctx.log('rx', `read ${shortUuid(ch.uuid)}`, toBytes(v))
        }
        if (p.notify || p.indicate) {
          ch.addEventListener('characteristicvaluechanged', () => {
            if (ch.value) ctx.log('rx', shortUuid(ch.uuid), toBytes(ch.value))
          })
          await queue(() => ch.startNotifications()).catch((e: Error) =>
            ctx.log('error', `subscribe ${shortUuid(ch.uuid)}: ${e.message}`),
          )
        }
      }
    }
    ctx.log('info', 'Explorer ready — step on the scale and watch the packet log. ')
  },
}
