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
    user: { sex: 'male', age: 30, heightCm: 170, slot: 1, key: 1000, anchorKg: 92.9 },
    live: (r) => live.push(r),
    result: (r) => results.push(r),
    log: () => {},
    notice: (m) => notices.push(m),
  }
  await qnProtocol.start(server, ctx)
  return { fff1, fff2, ae01, ae02, live, results, notices }
}

const sum = (b: number[]) => b.reduce((a, x) => a + x, 0) & 0xff
const withCs = (b: number[]) => [...b, sum(b)]
const H = (b: number[]) => b.map((x) => x.toString(16).padStart(2, '0')).join(' ')

// An Arboleaf 8-electrode handshake (20-byte 0x12); MAC replaced with a dummy.
const INFO = H(withCs(P('12 14 ff 06 05 04 03 02 01 23 0f 51 00 03 05 03 e0 6f eb')))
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
    // slot 1, key 03e8, male, 30 y, 1700 mm, algorithm 4
    expect(w[2]).toBe('a0 0d 02 01 03 e8 00 1e 06 a4 04 02 69')
    expect(w[3]).toBe('22 06 ff 00 03 2a')
    // 92.90 kg = 0x244a
    expect(w[4]).toBe('a2 06 01 24 4a 17')
    expect(w[5]).toBe(w[4])
    // The user-delete frame must never be sent.
    expect(w.some((x) => x.startsWith('a0 0d 04'))).toBe(false)
    expect(w).toHaveLength(6)
  })

  /**
   * Split a one-part 0xB1 into the parts this firmware sends over the air:
   * 8 parts, 15 payload bytes each and 9 in the last (20-byte frames + one 14-byte).
   */
  const splitB1 = (frame: ArrayLike<number>) => {
    const payload = Array.from(frame).slice(4, 118)
    const sizes = [15, 15, 15, 15, 15, 15, 15, 9]
    let at = 0
    return sizes.map((n, i) => withCs([0xb1, n + 5, sizes.length, i + 1, ...payload.slice(at, (at += n))]))
  }
  /** An empty stored record (slot 1, 92.70 kg, nothing measured), as replayed after START. */
  const emptyB1 = () => {
    const payload = new Array(114).fill(0)
    payload[0] = 0x01
    payload[1] = 9270 & 0xff
    payload[2] = 9270 >> 8
    return withCs([0xb1, 0x77, 0x01, 0x01, ...payload])
  }

  it('ignores the replayed result, then takes the 8-part result of this weigh-in', async () => {
    const { fff1, live, results, notices } = await setup()
    await fff1.emit(INFO, 350)
    await fff1.emit(READY)
    for (const f of splitB1(emptyB1())) await fff1.emit(f, 5)
    expect(results).toHaveLength(0) // replay before stepping on: not this weigh-in

    // Live frames from the public CS10E capture (ble-scale-sync #331).
    await fff1.emit('10 14 01 00 11 24 36 00 00 00 00 00 00 00 00 00 00 00 00 90')
    await fff1.emit('10 14 01 00 11 24 4a 00 00 00 00 00 00 00 00 00 00 00 00 a4')
    await fff1.emit('10 14 01 01 11 24 4a 00 00 00 00 00 00 00 00 00 00 00 00 a5')
    expect(live.map((l) => l.weightKg)).toEqual([92.7, 92.9, 92.9])
    expect(results).toEqual([{ weightKg: 92.9 }])
    expect(notices.at(-1)).toMatch(/hold the handle/i)

    for (const f of splitB1(B1_CS10E)) await fff1.emit(f, 5)
    const r = results.at(-1)!
    expect(results).toHaveLength(2)
    expect(r.weightKg).toBe(92.9)
    const c = r.composition!
    expect(r.bodyFatPct).toBe(c.fatPct)
    expect(c.fatPct).toBeGreaterThan(0)
    expect(c.score).toBeGreaterThan(0)
    expect(Math.abs(c.leanMassPct + c.fatPct - 100)).toBeLessThanOrEqual(0.15)
    // muscle and bone arrive as % of weight (0x14 [3] bit 0 set)
    expect(c.muscleKg).toBeCloseTo((c.musclePct * r.weightKg) / 100, 6)
    expect(r.segments!.adjusted).toHaveLength(10)
    expect(notices.at(-1)).toMatch(/% fat, body score/)
  })

  it('ignores a result whose weight does not match this weigh-in', async () => {
    const { fff1, results } = await setup()
    await fff1.emit(INFO, 350)
    await fff1.emit(READY)
    // stable at 75.00 kg (0x1d4c)
    await fff1.emit(H(withCs(P('10 14 01 01 11 1d 4c 00 00 00 00 00 00 00 00 00 00 00 00'))))
    await fff1.emit(B1_CS10E) // 92.9 kg: not this weigh-in
    expect(results).toEqual([{ weightKg: 75 }])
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
