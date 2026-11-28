import { describe, expect, it } from 'vitest'
import type { LiveReading, ProtocolContext, ScaleResult } from '../types'
import { hex } from '../util'
import { qnProtocol } from './qn'
import { B1_CS10E } from './qn/frames.test'

const P = (h: string) => h.trim().split(/\s+/).map((x) => parseInt(x, 16))
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const uuid = (n: number) => `0000${n.toString(16)}-0000-1000-8000-00805f9b34fb`

class FakeChar extends EventTarget {
  value?: DataView
  written: string[] = []
  constructor(
    public uuid: string,
    public properties: Partial<BluetoothCharacteristicProperties>,
  ) {
    super()
  }
  async startNotifications() {
    return this
  }
  async writeValueWithResponse(b: ArrayBuffer) {
    this.written.push(hex(new Uint8Array(b)))
  }
  async writeValueWithoutResponse(b: ArrayBuffer) {
    this.written.push(hex(new Uint8Array(b)))
  }
  async emit(bytes: string | ArrayLike<number>, wait = 100) {
    const arr = typeof bytes === 'string' ? P(bytes) : Array.from(bytes)
    this.value = new DataView(new Uint8Array(arr).buffer)
    this.dispatchEvent(new Event('characteristicvaluechanged'))
    await sleep(wait) // past the duplicate filter and the driver's own pacing
  }
}

async function setup(withAe00 = false) {
  const fff1 = new FakeChar(uuid(0xfff1), { notify: true })
  const fff2 = new FakeChar(uuid(0xfff2), { write: true })
  const ae01 = new FakeChar(uuid(0xae01), { writeWithoutResponse: true })
  const ae02 = new FakeChar(uuid(0xae02), { notify: true })
  const server = {
    getPrimaryService: async (id: number) => {
      if (id === 0xfff0) return { getCharacteristic: async (c: number) => (c === 0xfff1 ? fff1 : fff2) }
      if (id === 0xae00 && withAe00) return { getCharacteristic: async (c: number) => (c === 0xae01 ? ae01 : ae02) }
      throw new Error('not found')
    },
  } as unknown as BluetoothRemoteGATTServer
  const live: LiveReading[] = []
  const results: ScaleResult[] = []
  const notices: string[] = []
  const ctx: ProtocolContext = {
    unit: 'kg',
    user: { sex: 'male', age: 33, heightCm: 183, slot: 1, key: 1000, anchorKg: 128.4 },
    live: (r) => live.push(r),
    result: (r) => results.push(r),
    log: () => {},
    notice: (m) => notices.push(m),
  }
  await qnProtocol.start(server, ctx)
  return { fff1, fff2, ae01, ae02, live, results, notices }
}

// The user's real Arboleaf handshake (8-electrode, 20-byte 0x12).
const INFO = '12 14 ff 49 52 20 00 07 ff 23 0f 51 00 03 05 03 e0 6f eb ae'
const READY = '14 0f ff 01 00 01 00 00 09 01 fd 08 01 01 35'
const CONFIG_REQ = '21 07 ff 01 64 2e ba'

describe('QN ext20 (Arboleaf 8-electrode) vendor-app sequence', () => {
  it('sends config, time, profile with key 1000, then START and the weight anchor twice', async () => {
    const { fff1, fff2 } = await setup()
    await fff1.emit(INFO, 350)
    await fff1.emit(READY)
    await fff1.emit(CONFIG_REQ, 300)
    await fff1.emit('a1 07 02 01 01 07 b3', 500) // accepted

    const w = fff2.written
    expect(w[0]).toBe('13 09 ff 01 10 00 00 00 2c')
    expect(w[1].startsWith('20 08 ff ')).toBe(true)
    // slot 1, key 03e8, male, 33 y, 1830 mm, algorithm 4
    expect(w[2]).toBe('a0 0d 02 01 03 e8 00 21 07 26 04 02 ef')
    expect(w[3]).toBe('22 06 ff 00 03 2a')
    // 128.40 kg = 0x3228
    expect(w[4]).toBe('a2 06 01 32 28 03')
    expect(w[5]).toBe(w[4])
    // The user-delete frame must never be sent.
    expect(w.some((x) => x.startsWith('a0 0d 04'))).toBe(false)
    expect(w).toHaveLength(6)
  })

  // The user's real session (2026-11-28 11:23–11:24): an empty replayed 0xB1 right after
  // START, then a weigh-in at 127.9 kg and its 8-part 0xB1 result.
  const REPLAY_B1 = [
    'b1 14 08 01 01 d8 31 00 00 00 00 00 00 00 00 00 00 00 00 d8',
    'b1 14 08 02 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 cf',
    'b1 14 08 03 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 d0',
    'b1 14 08 04 00 00 7d 01 00 00 00 00 00 00 00 00 00 00 00 4f',
    'b1 14 08 05 00 00 00 00 00 00 00 00 00 00 00 d6 b0 92 14 fe',
    'b1 14 08 06 df aa 92 14 ea 0b db 14 55 6f 92 14 25 6e 92 75',
    'b1 14 08 07 14 20 a0 92 14 77 98 92 14 ee 0a f0 14 b3 64 16',
    'b1 0e 08 08 92 14 71 63 92 14 59 09 02 53',
  ]
  const REAL_B1 = [
    'b1 14 08 01 01 f6 31 ac 0a ad 09 5c 0a 31 09 70 07 6f 06 ee',
    'b1 14 08 02 f3 07 da 06 1b 01 f9 00 4a 0d f1 0b 0d 0d 8a b5',
    'b1 14 08 03 0b 72 08 7e 07 5f 08 67 07 f9 00 e9 00 80 01 12',
    'b1 14 08 04 00 00 7e 01 bb 01 49 02 14 28 16 08 8c 00 00 3d',
    'b1 14 08 05 1e 00 67 02 47 01 8e 01 1a 02 06 e2 84 f9 0d be',
    'b1 14 08 06 80 82 f9 0d bc 09 9e 0d 70 54 f9 0d b6 53 f9 17',
    'b1 14 08 07 0d 6b 77 f9 0d 65 73 f9 0d 16 09 a9 0d eb 4a b1',
    'b1 0e 08 08 f9 0d 07 4a f9 0d eb 0e 01 26',
  ]

  it('ignores the replayed result, then takes the real 8-part result of this weigh-in', async () => {
    const { fff1, live, results, notices } = await setup()
    await fff1.emit(INFO, 350)
    await fff1.emit(READY)
    for (const f of REPLAY_B1) await fff1.emit(f, 5)
    expect(results).toHaveLength(0) // replay before stepping on: not this weigh-in

    await fff1.emit('10 14 01 00 11 2e 5e 00 00 00 00 00 00 00 00 00 00 00 00 c2')
    await fff1.emit('10 14 01 00 11 31 f6 00 00 00 00 00 00 00 00 00 00 00 00 5d')
    await fff1.emit('10 14 01 01 11 31 f6 00 00 00 00 00 00 00 00 00 00 00 00 5e')
    expect(live.map((l) => l.weightKg)).toEqual([118.7, 127.9, 127.9])
    expect(results).toEqual([{ weightKg: 127.9 }])
    expect(notices.at(-1)).toMatch(/hold the handle/i)

    for (const f of REAL_B1) await fff1.emit(f, 5)
    const r = results.at(-1)!
    expect(results).toHaveLength(2)
    expect(r.weightKg).toBe(127.9)
    expect(r.bodyFatPct).toBe(38.4)
    expect(r.composition).toMatchObject({
      fatPct: 38.4, waterPct: 44.3, visceralFat: 20, bodyAge: 40, bmrKcal: 2070,
      proteinPct: 14, leanMassPct: 61.5, subcutaneousFatPct: 32.7, skeletalMusclePct: 39.8,
      score: 53.8, bmi: 38.2,
    })
    // muscle and bone arrive as % of weight (0x14 [3] bit 0 set)
    expect(r.composition!.muscleKg).toBeCloseTo((58.5 * 127.9) / 100, 6)
    expect(r.composition!.boneKg).toBeCloseTo((3 * 127.9) / 100, 6)
    expect(r.segments!.adjusted).toEqual([340.2, 305.7, 334.1, 295.4, 216.2, 191.8, 214.3, 189.5, 24.9, 23.3])
    expect(notices.at(-1)).toMatch(/38.4 % fat, body score 53.8/)
  })

  it('ignores a result whose weight does not match this weigh-in', async () => {
    const { fff1, results } = await setup()
    await fff1.emit(INFO, 350)
    await fff1.emit(READY)
    await fff1.emit('10 14 01 01 11 32 28 00 00 00 00 00 00 00 00 00 00 00 00 91')
    await fff1.emit(B1_CS10E) // 92.9 kg, someone else's record
    expect(results).toEqual([{ weightKg: 128.4 }])
  })

  it('surfaces a refused profile', async () => {
    const { fff1, notices } = await setup()
    await fff1.emit(INFO, 350)
    await fff1.emit(READY)
    await fff1.emit(CONFIG_REQ, 300)
    await fff1.emit('a1 07 02 01 00 00 ab')
    expect(notices.at(-1)).toMatch(/refused user slot 1/)
  })

  it('answers the AE00 JieLi challenge on AE01', async () => {
    const { ae01, ae02, fff1 } = await setup(true)
    await fff1.emit(INFO, 350)
    expect(ae01.written[0]).toBe('fe dc ba c0 06 00 02 01 01 ef')
    await ae02.emit('00 4a ec 29 cd ba ab f2 fb e3 46 7c c2 54 f8 1b e8')
    expect(ae01.written.at(-1)).toBe('01 b3 83 3f 20 95 34 f7 36 81 c0 fe be cb 85 46 6d')
  })
})
