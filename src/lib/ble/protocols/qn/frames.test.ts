import { describe, expect, it } from 'vitest'
import {
  buildConfig,
  buildMeasurementTrigger,
  buildStart,
  buildUserProfileFrame,
  decodeExtendedResult,
  hasValidSumChecksum,
  joinExtendedResultParts,
  withChecksum,
} from './frames'
import { jieliAuthResponse, e1 } from './jieli'

const P = (h: string) => new Uint8Array(h.trim().split(/\s+/).map((x) => parseInt(x, 16)))
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ')
const H = (h: string) => new Uint8Array(h.match(/../g)!.map((x) => parseInt(x, 16)))
const HX = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')

/** One-part 0xB1 frames from a real Arboleaf CS10E (ble-scale-sync fixtures, issue #331). */
const B1_CS10E_331 = H(
  'b17701010163247b0d0c0c110db20b3f0a0f09140ae3080901e800290dc50b2b0dd30b410a250910' +
    '0aef080301e100ee00000019012602d4020a296e07ae00002600fa02d000ec01c602079c839301b3' +
    '8393011e0a7c018c669301a3649301ad75930140769301c7087b01755b930154599301fc0a0158',
)
/** The 2026-11-04 weigh-in, the same frame as in the captured session log. */
export const B1_CS10E = P(
  'b1 77 01 01 01 4a 24 22 0d b7 0b 27 0d c7 0b aa 0a 80 09 39 0a 19 09 10 01 ea 00 2e 0d c9 ' +
    '0b 30 0d d7 0b 48 0a 2c 09 15 0a f4 08 04 01 e1 00 ed 00 00 00 18 01 26 02 d4 02 0a 29 6c ' +
    '07 ad 00 00 26 00 fb 02 cf 00 ec 01 c8 02 07 cf 83 8e 01 e2 83 8e 01 26 0a 77 01 d3 66 8e ' +
    '01 d4 64 8e 01 da 75 8e 01 69 76 8e 01 cd 08 77 01 b5 5b 8e 01 84 59 8e 01 f5 0a 01 9a',
)

describe('QN frame builders (byte-pinned to vendor-app captures)', () => {
  it('builds the Arboleaf app profile frame', () => {
    // Captured: a0 0d 02 01 03 e8 00 33 07 1c 04 02 f7  (male, 51 y, 182.0 cm, key 1000)
    expect(hex(buildUserProfileFrame({ slot: 1, key: 1000, sex: 'male', age: 51, heightCm: 182 }))).toBe(
      'a0 0d 02 01 03 e8 00 33 07 1c 04 02 f7',
    )
  })
  it('builds config, START and trigger', () => {
    expect(hex(buildConfig(0xff, 'kg'))).toBe('13 09 ff 01 10 00 00 00 2c')
    expect(hex(buildStart(0xff, 1))).toBe('22 06 ff 00 03 2a')
    expect(hex(buildStart(0xff, 2))).toBe('22 06 ff 00 05 2c')
    // ble-scale-sync's capture: 77.15 kg -> 0x1e23
    expect(hex(buildMeasurementTrigger(77.15, 1)).startsWith('a2 06 01 1e 23')).toBe(true)
    expect(hasValidSumChecksum(withChecksum([1, 2, 3]))).toBe(true)
  })
})

describe('0xB1 extended result decode', () => {
  it('decodes the real CS10E frame to the values ble-scale-sync pins', () => {
    const r = decodeExtendedResult(B1_CS10E_331)!
    expect(r).not.toBeNull()
    expect(r.slot).toBe(1)
    expect(r.weightKg).toBe(93.15)
    expect(r.original).toEqual([345.1, 308.4, 334.5, 299.4, 262.3, 231.9, 258, 227.5, 26.5, 23.2])
    expect(r.adjusted).toEqual([336.9, 301.3, 337.1, 302.7, 262.5, 234.1, 257.6, 228.7, 25.9, 22.5])
    expect(r.fatPct).toBe(23.8)
    expect(r).toMatchObject({
      bmi: 28.1, waterPct: 55, muscle: 72.4, visceralFat: 10, bodyAge: 41, bmrKcal: 1902,
      proteinPct: 17.4, bone: 3.8, leanMassPct: 76.2, subcutaneousFatPct: 20.8,
      skeletalMusclePct: 49.2, score: 71, bodyShape: 7,
    })
  })

  it('decodes the second capture into self-consistent values', () => {
    const r = decodeExtendedResult(B1_CS10E)!
    expect(r.weightKg).toBe(92.9)
    expect(Math.abs(r.leanMassPct + r.fatPct - 100)).toBeLessThanOrEqual(0.15)
    expect(Math.abs(r.leanMassPct - r.bone - r.muscle)).toBeLessThanOrEqual(0.15)
    const ffm = r.weightKg * (1 - r.fatPct / 100)
    expect(Math.abs(370 + 21.6 * ffm - r.bmrKcal)).toBeLessThanOrEqual(2)
    // limbs are hundreds of ohm, trunk tens
    expect(Math.min(...r.original.slice(0, 8))).toBeGreaterThan(5 * Math.max(...r.original.slice(8)))
  })

  it('joins a split 0xB1 back into the same record', () => {
    // Split the 114-byte payload into 40 + 40 + 34, each part with its own header/checksum.
    const payload = Array.from(B1_CS10E.subarray(4, 118))
    const sizes = [40, 40, 34]
    let at = 0
    const parts = sizes.map((n, i) => {
      const chunk = payload.slice(at, (at += n))
      return withChecksum([0xb1, n + 5, sizes.length, i + 1, ...chunk])
    })
    const joined = joinExtendedResultParts(parts)!
    expect(decodeExtendedResult(joined)).toEqual(decodeExtendedResult(B1_CS10E))
    expect(joinExtendedResultParts([parts[0], parts[2], parts[1]])).toBeNull()
    expect(joinExtendedResultParts(parts.slice(0, 2))).toBeNull()
  })
})

describe('JieLi AE00 auth', () => {
  it('matches the Bluetooth spec E1 sample vectors', () => {
    const vectors: [string, string, string, string][] = [
      ['00000000000000000000000000000000', '000000000000', '00000000000000000000000000000000', '056c0fe648afcdd4bd40fef76693b113'],
      ['159dd9f43fc3d328efba0cd8a861fa57', '7ca89b233c2d', 'bc3f30689647c8d7c5a03ca80a91eceb', '8d5205c53ed75df4abd9af638d144e94'],
      ['45298d06e46bac21421ddfbed94c032b', 'c62f19f6ce98', '0891caee063f5da1809577ff94ccdcfb', '00507e5f2a5f19fbf60907e69f39ca9f'],
      ['35949a914225fabad91995d226de1d92', 'f428f0e624b3', '0ecd61782b4128480c05dc45542b1b8c', '80e5629ca6fe4dcde3924611d3cc6ba1'],
    ]
    for (const [key, addr, rand, out] of vectors) expect(HX(e1(H(key), H(rand), H(addr)))).toBe(out)
  })
  it('answers captured scale challenges', () => {
    const pairs: [string, string][] = [
      ['4aec29cdbaabf2fbe3467cc254f81be8', 'b3833f209534f73681c0febecb85466d'],
      ['e78d765a2e63339fc99a66320db73158', 'ade992145ab89adf32a1188daf81cb96'],
      ['5a255d051758e95ed4abb2cdc69bb454', 'e33c7c6052d8f88cf4659a004e44ba11'],
      ['41213ddc8770e93ea141e1fc673e017e', '1d01910f7b913c816858e788d7250b10'],
      ['97eadc6b968f385c2aecb03bfb32af3c', '075b87ae03d1fac9ed1b54e761c0b47c'],
      ['b1852b27c416ae9cfcc074f6e557e1ad', '4c88b5e54afd87c42af758fc59cdf0d2'],
      ['b955ec4ca696e06ee993477a91b97fdf', '5358042a6b3951f66bf61f0d2786f722'],
      ['8c9a6ed2e94cf944265c482e87fc8376', '0916698330bc972260776984f1d4f29d'],
      ['f53ecda8bac0b6aabb6e7342b64e191a', '09a4693c5b62155f536999a90c299ae9'],
      ['e748bfaf532c3f6a4144ba5c661950ec', '7fb31bf5e63728facd1a7854063f5081'],
    ]
    for (const [c, r] of pairs) {
      const out = jieliAuthResponse(new Uint8Array([0x00, ...H(c)]))
      expect(out[0]).toBe(0x01)
      expect(HX(out.subarray(1))).toBe(r)
    }
  })
})
