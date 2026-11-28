/**
 * Bluetooth SIG standard services:
 *   Weight Scale 0x181D       -> Weight Measurement 0x2A9D (indicate)
 *   Body Composition 0x181B   -> Body Composition Measurement 0x2A9C (indicate)
 *
 * Note: many standard scales only send data to a registered user (User Data
 * Service 0x181C). Readings taken as a "guest" are usually still delivered.
 */
import type { ProtocolContext, ScaleProtocol, ScaleResult } from '../types'
import { createQueue, toBytes, uuid16 } from '../util'

const LB_TO_KG = 0.45359237

export function parseWeightMeasurement(v: DataView): ScaleResult {
  const flags = v.getUint8(0)
  const imperial = (flags & 0x01) !== 0
  let o = 1
  const raw = v.getUint16(o, true)
  o += 2
  const weightKg = imperial ? raw * 0.01 * LB_TO_KG : raw * 0.005
  if (flags & 0x02) o += 7 // timestamp
  if (flags & 0x04) o += 1 // user id
  let bmi: number | undefined
  if (flags & 0x08 && v.byteLength >= o + 2) bmi = v.getUint16(o, true) * 0.1
  return { weightKg, bmi }
}

export function parseBodyComposition(v: DataView): ScaleResult & { weightKg: number } {
  const flags = v.getUint16(0, true)
  const imperial = (flags & 0x0001) !== 0
  const massRes = imperial ? 0.01 * LB_TO_KG : 0.005
  let o = 2
  const u16 = () => {
    const x = v.getUint16(o, true)
    o += 2
    return x
  }
  const r: ScaleResult = { weightKg: 0 }
  r.bodyFatPct = u16() * 0.1
  if (flags & 0x0002) o += 7 // timestamp
  if (flags & 0x0004) o += 1 // user id
  if (flags & 0x0008) r.bmrKcal = u16() / 4.184 // spec unit is kJ
  if (flags & 0x0010) r.musclePct = u16() * 0.1
  if (flags & 0x0020) u16() // muscle mass
  if (flags & 0x0040) u16() // fat free mass
  if (flags & 0x0080) u16() // soft lean mass
  if (flags & 0x0100) r.waterMassKg = u16() * massRes
  if (flags & 0x0200) r.impedance = u16() * 0.1
  if (flags & 0x0400) r.weightKg = u16() * massRes
  return r
}

export const standardProtocol: ScaleProtocol = {
  id: 'standard',
  name: 'Bluetooth standard Weight Scale / Body Composition',

  matches(uuids) {
    return uuids.includes(uuid16(0x181d)) || uuids.includes(uuid16(0x181b))
  },

  async start(server, ctx: ProtocolContext) {
    const queue = createQueue()
    let lastWeight = 0

    const subscribe = async (
      serviceId: number,
      charId: number,
      handle: (v: DataView) => void,
    ) => {
      const svc = await server.getPrimaryService(serviceId).catch(() => null)
      if (!svc) return
      const ch = await svc.getCharacteristic(charId)
      ch.addEventListener('characteristicvaluechanged', () => {
        if (!ch.value) return
        ctx.log('rx', `0x${charId.toString(16).toUpperCase()}`, toBytes(ch.value))
        try {
          handle(ch.value)
        } catch (e) {
          ctx.log('error', `parse failed: ${(e as Error).message}`)
        }
      })
      await queue(() => ch.startNotifications())
      ctx.log('info', `subscribed to 0x${charId.toString(16).toUpperCase()}`)
    }

    await subscribe(0x181d, 0x2a9d, (v) => {
      const r = parseWeightMeasurement(v)
      lastWeight = r.weightKg
      ctx.live({ weightKg: r.weightKg, stable: true })
      ctx.result(r)
    })
    await subscribe(0x181b, 0x2a9c, (v) => {
      const r = parseBodyComposition(v)
      if (!r.weightKg) r.weightKg = lastWeight
      if (r.weightKg) ctx.result(r)
    })
  },
}
