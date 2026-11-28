/**
 * QN / Yolanda protocol — Arboleaf ("QN-Scale") and other Qingniu-chipset scales.
 *
 * Two dialects, picked from the scale's 0x12 info frame:
 *
 *  • ext20 — a 20-byte 0x12 (Arboleaf CS10E/CS10G 8-electrode scales, GE CS 10 G).
 *    Follows the vendor-app sequence documented by ble-scale-sync
 *    (https://github.com/KristianP26/ble-scale-sync, GPL-3.0), src/scales/qn-scale:
 *      0x12 → [AE01 init] 0x13 config
 *      0x14 → 0x20 time sync, [AE01 "pass"]
 *      0x21 → A00D profile ("visit", slot + user key 1000 + sex/age/height)
 *             → wait for `a1 .. 02 <slot> <ok>` → 0x22 START → A2 weight anchor ×2
 *      0x10 (20-byte) live weight, [3] 00 measuring / 01 stable, [5..6] BE /100
 *      0xB1 result (one 119-byte part or several) with the scale's own body
 *           composition and the 10 segment impedances
 *      AE02 JieLi challenge → AE01 response
 *
 *  • classic — shorter 0x12 (foot-only QN scales), per openScale's QNHandler.
 *
 * Never sent: `a0 0d 04 <mask> ..` — per the vendor SDK that frame DELETES user
 * slots on the scale (ble-scale-sync #461).
 */
import type { ProtocolContext, ScaleProtocol, ScaleResult } from '../types'
import { createQueue, toBytes, uuid16, writeChar } from '../util'
import {
  AE01_INIT,
  AE01_PASS,
  SCALE_EPOCH_OFFSET,
  buildConfig,
  buildMeasurementTrigger,
  buildStart,
  buildTimeSync,
  buildUserProfileFrame,
  decodeExtendedResult,
  joinExtendedResultParts,
  withChecksum,
  type ExtendedResult,
} from './qn/frames'
import { isJieliChallenge, jieliAuthResponse } from './qn/jieli'

const DUPLICATE_WINDOW_MS = 80
const PROFILE_ANSWER_TIMEOUT_MS = 1000
const TRIGGER_GAP_MS = 150
const MAX_AE00_RESPONSES = 3

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const scaleNow = () => Math.floor(Date.now() / 1000) - SCALE_EPOCH_OFFSET
const u16be = (d: Uint8Array, i: number) => (d[i] << 8) | d[i + 1]
const u16le = (d: Uint8Array, i: number) => d[i] | (d[i + 1] << 8)
const le32 = (t: number) => [t & 0xff, (t >> 8) & 0xff, (t >> 16) & 0xff, (t >>> 24) & 0xff]
const hex2 = (n: number) => n.toString(16).padStart(2, '0')

type Dialect = 'unknown' | 'classic' | 'ext20'

export const qnProtocol: ScaleProtocol = {
  id: 'qn',
  name: 'QN / Yolanda (Arboleaf)',

  matches(uuids) {
    return uuids.includes(uuid16(0xffe0)) || uuids.includes(uuid16(0xfff0))
  },

  async start(server, ctx: ProtocolContext) {
    const queue = createQueue()
    let variant: 1 | 2
    let service: BluetoothRemoteGATTService
    try {
      service = await server.getPrimaryService(0xffe0)
      variant = 1
    } catch {
      service = await server.getPrimaryService(0xfff0)
      variant = 2
    }
    const notifyChar = await service.getCharacteristic(variant === 1 ? 0xffe1 : 0xfff1)
    const cmdChar = await service.getCharacteristic(variant === 1 ? 0xffe3 : 0xfff2)
    const timeChar =
      variant === 1 ? ((await service.getCharacteristic(0xffe4).catch(() => null)) ?? cmdChar) : cmdChar

    // Optional AE00 gate (JieLi chip, newer firmware).
    let ae01: BluetoothRemoteGATTCharacteristic | null = null
    let ae02: BluetoothRemoteGATTCharacteristic | null = null
    try {
      const ae = await server.getPrimaryService(0xae00)
      ae01 = await ae.getCharacteristic(0xae01)
      ae02 = await ae.getCharacteristic(0xae02)
    } catch {
      /* not present, or not granted (re-pair to grant AE00) */
    }
    ctx.log('info', `QN protocol, hardware type ${variant}${ae01 ? ', AE00 present' : ''}`)

    // ── session state ──
    const sessionStart = scaleNow()
    let dialect: Dialect = 'unknown'
    let protocolType = 0x00
    let divisor = 100
    let muscleIsPct = true
    let configSent = false
    let readySent = false
    let profileSent = false
    let resolveProfileAnswer: (() => void) | null = null
    let stableReported = false
    /** Weight of this weigh-in's stable live frame; a 0xB1 must match it to count. */
    let stableWeightKg: number | null = null
    let compositionReported = false
    let resultParts: Uint8Array[] = []
    let ae00Responses = 0
    let classicAckedWeight: number | null = null
    let classicQueryTimer: ReturnType<typeof setTimeout> | null = null
    let classicGotWeight = false
    let lastPacket = { key: '', t: 0 }

    const send = (c: BluetoothRemoteGATTCharacteristic, bytes: Uint8Array, label: string) =>
      queue(async () => {
        ctx.log('tx', label, bytes)
        await writeChar(c, bytes)
      }).catch((e: unknown) => ctx.log('error', `write ${label} failed: ${(e as Error).message}`))

    const sendAe01 = (bytes: Uint8Array, label: string) => (ae01 ? send(ae01, bytes, label) : Promise.resolve())

    // ── ext20 (8-electrode Arboleaf) ──
    const ext20OnInfo = async () => {
      await sendAe01(AE01_INIT, 'AE01 init')
      await sleep(200)
      await send(cmdChar, buildConfig(protocolType, ctx.unit), 'config')
    }

    const ext20OnReady = async () => {
      await send(cmdChar, buildTimeSync(protocolType), 'time (0x20)')
      await sendAe01(AE01_PASS, 'AE01 pass')
    }

    const ext20OnConfigRequest = async () => {
      const { slot, key, sex, age, heightCm, anchorKg } = ctx.user
      await sleep(200)
      const answered = new Promise<void>((r) => (resolveProfileAnswer = r))
      await send(
        cmdChar,
        buildUserProfileFrame({ slot, key, sex, age, heightCm }),
        `profile (slot ${slot}, key ${key}, ${sex}, ${age} y, ${heightCm} cm)`,
      )
      const ok = await Promise.race([answered.then(() => true), sleep(PROFILE_ANSWER_TIMEOUT_MS).then(() => false)])
      if (!ok) ctx.log('info', 'no answer to the profile frame within 1 s; starting anyway')
      await send(cmdChar, buildStart(protocolType, slot), 'START')
      const trigger = buildMeasurementTrigger(anchorKg, slot)
      for (let i = 0; i < 2; i++) {
        if (i) await sleep(TRIGGER_GAP_MS)
        await send(cmdChar, trigger, `weight anchor ${anchorKg.toFixed(1)} kg`)
      }
    }

    const ext20OnLive = (d: Uint8Array) => {
      if (d.length !== 20 || d[1] !== 0x14) return
      const status = d[3]
      if (d[4] !== 0x11 || (status !== 0x00 && status !== 0x01)) {
        ctx.log('info', `20-byte frame status ${status}, part 0x${hex2(d[4])} (not decoded)`)
        return
      }
      const weightKg = u16be(d, 5) / 100
      if (weightKg <= 0 || weightKg > 300) return
      const stable = status === 0x01
      ctx.live({ weightKg, stable })
      if (stable && !stableReported) {
        stableReported = true
        stableWeightKg = weightKg
        ctx.log('info', `stable weight ${weightKg.toFixed(2)} kg (slot ${d[2]}) — waiting for body composition`)
        ctx.result({ weightKg })
        ctx.notice?.('Weight saved. Hold the handle, arms straight, until the scale finishes.')
      } else if (!stable && stableReported) {
        // A new weigh-in started: allow its own stable frame and result.
        stableReported = false
        stableWeightKg = null
        compositionReported = false
      }
    }

    const emitComposition = (r: ExtendedResult, source: string) => {
      const w = r.weightKg
      const measured = r.fatPct > 0 && [...r.original, ...r.adjusted].some((v) => v > 0)
      ctx.log(
        'info',
        `${source}: ${w} kg, slot ${r.slot}, fat ${r.fatPct} %, score ${r.score}, ` +
          `segments Ω ${r.adjusted.map((v) => v.toFixed(1)).join('/')}`,
      )
      if (compositionReported) {
        ctx.log('info', 'result ignored: this weigh-in already has one')
        return
      }
      // Right after START the scale replays its last stored result (often empty).
      // Only a result that follows this weigh-in's stable frame, at its weight, counts.
      if (stableWeightKg === null) {
        ctx.log('info', 'result ignored: arrived before this weigh-in (replayed earlier result)')
        return
      }
      if (Math.abs(w - stableWeightKg) > 1) {
        ctx.log('info', `result ignored: ${w} kg does not match this weigh-in (${stableWeightKg} kg)`)
        return
      }
      if (!(w > 5 && w < 300)) return
      compositionReported = true
      const result: ScaleResult = { weightKg: w }
      if (measured) {
        const muscleKg = muscleIsPct ? (r.muscle * w) / 100 : r.muscle
        const boneKg = muscleIsPct ? (r.bone * w) / 100 : r.bone
        result.bodyFatPct = r.fatPct
        result.bmrKcal = r.bmrKcal
        result.composition = {
          fatPct: r.fatPct,
          waterPct: r.waterPct,
          muscleKg,
          musclePct: (muscleKg / w) * 100,
          boneKg,
          visceralFat: r.visceralFat,
          bodyAge: r.bodyAge,
          bmrKcal: r.bmrKcal,
          proteinPct: r.proteinPct,
          leanMassPct: r.leanMassPct,
          subcutaneousFatPct: r.subcutaneousFatPct,
          skeletalMusclePct: r.skeletalMusclePct,
          score: r.score,
          bodyShape: r.bodyShape,
          bmi: r.bmi,
          heartRate: r.heartRate || undefined,
        }
        result.segments = { original: r.original, adjusted: r.adjusted }
        ctx.notice?.(`Body composition received: ${r.fatPct} % fat, body score ${r.score}.`)
      } else {
        ctx.notice?.('The scale sent no body composition (bare feet on the pads and hold the handle).')
      }
      ctx.live({ weightKg: w, stable: true })
      ctx.result(result)
    }

    const ext20OnResultB1 = (d: Uint8Array) => {
      if (d.length >= 4 && d[2] === 0x01 && d[3] === 0x01) {
        const r = decodeExtendedResult(d)
        if (r) emitComposition(r, '0xB1 result')
        else ctx.log('error', `0xB1 (${d.length} bytes) failed to decode`)
        return
      }
      // Split record: [2] part count, [3] part index.
      if (d[3] === 0x01) resultParts = []
      resultParts.push(d)
      ctx.log('info', `0xB1 part ${d[3]} of ${d[2]}`)
      if (resultParts.length === d[2]) {
        const joined = joinExtendedResultParts(resultParts)
        resultParts = []
        const r = joined && decodeExtendedResult(joined)
        if (r) emitComposition(r, '0xB1 result (joined)')
        else ctx.log('error', '0xB1 parts did not join into a valid record')
      }
    }

    const ext20OnHistoryB4 = (d: Uint8Array) => {
      if (d.length < 13) return
      const ts = (d[7] | (d[8] << 8) | (d[9] << 16) | (d[10] << 24)) >>> 0
      const kg = u16le(d, 11) / 100
      const when = new Date((ts + SCALE_EPOCH_OFFSET) * 1000).toLocaleString()
      ctx.log('info', `0xB4 history record: ${kg} kg at ${when}, slot 0x${hex2(d[4])} (not imported)`)
    }

    // ── classic QN (openScale QNHandler) ──
    const classicSendQuery = (attempt = 1) => {
      if (classicGotWeight || attempt > 6) return
      void send(cmdChar, withChecksum([0x22, 0x06, protocolType, 0x00, 0x03]), `query #${attempt}`)
      classicQueryTimer = setTimeout(() => classicSendQuery(attempt + 1), 3000)
    }

    const classicOnLive = (d: Uint8Array) => {
      const es30m = d[4] <= 0x02 && divisor === 10 && d.length >= 11
      let raw: number, stable: boolean, r1: number
      if (es30m) {
        stable = protocolType === 0xff ? d[4] === 0x02 : d[4] === 0x01 || d[4] === 0x02
        raw = u16be(d, 5)
        r1 = u16be(d, 7)
      } else {
        if (d.length < 10) return
        stable = d[5] === 1 || d[5] === 2
        raw = u16be(d, 3)
        r1 = u16be(d, 6)
      }
      let kg = raw / divisor
      if (kg <= 5 || kg >= 250) kg = raw / 10
      if (!(kg > 0 && kg < 300)) return
      ctx.live({ weightKg: kg, stable })
      if (!stable) return
      classicGotWeight = true
      if (classicQueryTimer) clearTimeout(classicQueryTimer)
      const impedance = protocolType === 0xff ? r1 / 10 : r1
      ctx.result({ weightKg: kg, impedance: impedance > 0 ? impedance : undefined })
      if (protocolType === 0xff && classicAckedWeight !== kg) {
        classicAckedWeight = kg
        void send(cmdChar, withChecksum([0x1f, 0x05, protocolType, 0x10]), 'ack')
      }
    }

    const classicOnStored = (d: Uint8Array) => {
      if (d.length < 17) return
      const ts = (d[6] | (d[7] << 8) | (d[8] << 16) | (d[9] << 24)) >>> 0
      const kg = u16be(d, 10) / 100
      const r1 = u16le(d, 13)
      if (!(kg > 5 && kg < 300)) return
      if (ts >= sessionStart - 90) {
        classicGotWeight = true
        ctx.live({ weightKg: kg, stable: true })
        ctx.result({ weightKg: kg, impedance: r1 > 0 ? r1 : undefined })
      } else {
        ctx.result({ weightKg: kg, impedance: r1 > 0 ? r1 : undefined, timestamp: (ts + SCALE_EPOCH_OFFSET) * 1000 })
      }
    }

    // ── dispatcher ──
    const onPacket = (d: Uint8Array) => {
      if (d.length < 3) return
      switch (d[0]) {
        case 0x12: {
          protocolType = d[2]
          dialect = d.length >= 20 && d[1] === d.length ? 'ext20' : 'classic'
          if (d.length > 10) divisor = d[10] === 1 ? 100 : 10
          ctx.log('info', `scale info: ${dialect} dialect, protocol type 0x${hex2(protocolType)}`)
          if (configSent) return
          configSent = true
          if (dialect === 'ext20') void ext20OnInfo()
          else {
            void send(cmdChar, buildConfig(protocolType, ctx.unit), 'config')
            void send(timeChar, new Uint8Array([0x02, ...le32(scaleNow())]), 'time (0x02)')
          }
          return
        }
        case 0x14:
          muscleIsPct = (d[3] & 0x01) === 1
          if (readySent) return
          readySent = true
          if (dialect === 'ext20') void ext20OnReady()
          else void send(cmdChar, buildTimeSync(protocolType), 'time (0x20)')
          return
        case 0x21:
          if (profileSent) return
          profileSent = true
          if (dialect === 'ext20') void ext20OnConfigRequest()
          else {
            const { sex, age, heightCm } = ctx.user
            const mm = Math.max(400, Math.min(2400, Math.trunc(heightCm) * 10))
            // openScale's frame shape (key 8), with the real profile instead of its constants.
            void send(
              cmdChar,
              withChecksum([0xa0, 0x0d, 0x02, 0x01, 0x00, 0x08, sex === 'male' ? 0 : 1, age & 0xff, mm >> 8, mm & 0xff, 0x04, 0x02]),
              'profile',
            )
            classicSendQuery()
          }
          return
        case 0xa1: {
          if (d.length >= 6 && d[2] === 0x02) {
            const ok = d[4] === 0x01
            ctx.log(ok ? 'info' : 'error', `scale ${ok ? 'ACCEPTED' : 'REFUSED'} the profile for slot ${d[3]}`)
            if (!ok && dialect === 'ext20') {
              ctx.notice?.(
                `The scale refused user slot ${d[3]}. Try another slot in your profile settings (the Arboleaf app often uses slot 1 or 2).`,
              )
            }
            resolveProfileAnswer?.()
            resolveProfileAnswer = null
          } else {
            ctx.log('info', 'scale ack 0xa1')
          }
          return
        }
        case 0xa3:
          ctx.log('info', 'scale ack 0xa3 (weight anchor)')
          return
        case 0x10:
          if (dialect === 'ext20' || (d.length === 20 && d[1] === 0x14)) ext20OnLive(d)
          else classicOnLive(d)
          return
        case 0xb1:
          ext20OnResultB1(d)
          return
        case 0xb4:
          ext20OnHistoryB4(d)
          return
        case 0x23:
          if (dialect === 'ext20') ctx.log('info', '0x23 stored-record frame (8-electrode layout, not imported)')
          else classicOnStored(d)
          return
        default:
          ctx.log('info', `unhandled opcode 0x${hex2(d[0])}`)
      }
    }

    const listen = (c: BluetoothRemoteGATTCharacteristic, handle: (d: Uint8Array) => void) =>
      c.addEventListener('characteristicvaluechanged', () => {
        if (!c.value) return
        const bytes = toBytes(c.value)
        // Chrome on Linux/BlueZ sometimes delivers each notification twice.
        const key = c.uuid + Array.from(bytes).join(',')
        const now = performance.now()
        if (key === lastPacket.key && now - lastPacket.t < DUPLICATE_WINDOW_MS) return
        lastPacket = { key, t: now }
        ctx.log('rx', c.uuid.slice(4, 8).toUpperCase(), bytes)
        handle(bytes)
      })

    ctx.registerWriter?.((bytes) => send(cmdChar, bytes, 'manual'))

    if (ae02) {
      listen(ae02, (d) => {
        if (!isJieliChallenge(d) || !ae01) return
        if (ae00Responses >= MAX_AE00_RESPONSES) {
          ctx.log('error', 'AE00 challenge repeated — the scale rejects our response')
          return
        }
        ae00Responses++
        void sendAe01(jieliAuthResponse(d), 'AE00 auth response')
      })
      await queue(() => ae02!.startNotifications()).catch(() => ctx.log('info', 'AE02 subscribe failed'))
    }

    listen(notifyChar, onPacket)
    await queue(() => notifyChar.startNotifications())

    if (variant === 1) {
      const ind = await service.getCharacteristic(0xffe2).catch(() => null)
      if (ind) {
        listen(ind, onPacket)
        await queue(() => ind.startNotifications()).catch(() => undefined)
      }
    }
  },
}
