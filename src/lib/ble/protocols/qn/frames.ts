/**
 * QN-family frame builders and decoders.
 *
 * Ported from ble-scale-sync (https://github.com/KristianP26/ble-scale-sync,
 * GPL-3.0), src/scales/qn-scale/frames.ts and constants.ts, where every layout
 * here is pinned against real vendor-app captures and the vendor's published
 * SDK (qnsdkX). Comments keep the upstream issue numbers for traceability.
 */

export const SCALE_EPOCH_OFFSET = 946684800 // 2000-01-01T00:00:00Z

/** User key the Arboleaf / GE / Feelfit apps register their user with (#463, #501). */
export const VENDOR_APP_USER_KEY = 1000
/** Body-fat algorithm byte the vendor apps send at [10] of the profile frame. */
export const VISIT_ALGORITHM = 0x04

export const RESULT_OPCODE_B1 = 0xb1
export const RESULT_OPCODE_B4 = 0xb4
/** Payload length of a one-part 0xB1 record (frame is this + 5 = 119 bytes). */
export const EXTENDED_RESULT_RECORD_LEN = 114

/** The ten 8-electrode channels: hands, feet, trunk, each at 20 and 100 kHz. */
export const EIGHT_CHANNEL_ORDER = [
  'LH20', 'LH100', 'RH20', 'RH100', 'LF20', 'LF100', 'RF20', 'RF100', 'T20', 'T100',
] as const

/** `body` + the family's trailing checksum (sum of all bytes, mod 256). */
export function withChecksum(body: number[]): Uint8Array {
  return new Uint8Array([...body, body.reduce((a, b) => a + b, 0) & 0xff])
}

export function hasValidSumChecksum(d: ArrayLike<number>): boolean {
  if (d.length < 2) return false
  let s = 0
  for (let i = 0; i < d.length - 1; i++) s = (s + d[i]) & 0xff
  return s === d[d.length - 1]
}

/** 0x13 config: `13 09 <proto> <unit 01 kg / 02 lb> 10 00 00 00 <cs>`. */
export function buildConfig(protocolType: number, unit: 'kg' | 'lb'): Uint8Array {
  return withChecksum([0x13, 0x09, protocolType, unit === 'lb' ? 0x02 : 0x01, 0x10, 0, 0, 0])
}

/** 0x20 time sync: `20 08 <proto> <secs since 2000, LE u32> <cs>`. */
export function buildTimeSync(protocolType: number, nowMs = Date.now()): Uint8Array {
  const s = (Math.floor(nowMs / 1000) - SCALE_EPOCH_OFFSET) >>> 0
  return withChecksum([0x20, 0x08, protocolType, s & 0xff, (s >> 8) & 0xff, (s >> 16) & 0xff, (s >>> 24) & 0xff])
}

/**
 * A00D #2 user profile ("visit"):
 *   a0 0d 02 <slot> <key u16 BE> <sex 0 m / 1 f> <age> <height mm u16 BE> <algorithm> 02 <cs>
 * Captured from the Arboleaf app: `a0 0d 02 01 03 e8 00 33 07 1c 04 02 f7`.
 * The scale answers `a1 <len> 02 <slot> <01 accepted / 00 refused> ..`.
 */
export function buildUserProfileFrame(opts: {
  slot: number
  key: number
  sex: 'male' | 'female'
  age: number
  heightCm: number
  algorithm?: number
}): Uint8Array {
  const age = Math.min(0xff, Math.max(1, Math.round(opts.age)))
  const mm = Math.min(0xffff, Math.max(0, Math.round(opts.heightCm * 10)))
  return withChecksum([
    0xa0, 0x0d, 0x02, opts.slot & 0xff, (opts.key >> 8) & 0xff, opts.key & 0xff,
    opts.sex === 'female' ? 0x01 : 0x00, age, (mm >> 8) & 0xff, mm & 0xff,
    (opts.algorithm ?? VISIT_ALGORITHM) & 0xff, 0x02,
  ])
}

/**
 * 0x22 START / stored-data query: `22 06 <proto> <mask u16 BE> <cs>` with
 * mask `1 | (1 << slot)` (00 03 for slot 1, 00 05 for slot 2).
 */
export function buildStart(protocolType: number, slot: number): Uint8Array {
  const mask = (1 | (1 << slot)) & 0xffff
  return withChecksum([0x22, 0x06, protocolType, (mask >> 8) & 0xff, mask & 0xff])
}

/**
 * A2 weight anchor / measurement trigger: `a2 06 <slot> <kg*100 u16 BE> <cs>`.
 * The 20-byte firmware gates the weigh-in on this "last known weight" (#235).
 */
export function buildMeasurementTrigger(weightKg: number, slot: number): Uint8Array {
  const v = Math.min(0xffff, Math.max(0, Math.round(weightKg * 100)))
  return withChecksum([0xa2, 0x06, slot & 0xff, (v >> 8) & 0xff, v & 0xff])
}

/** The AE01 frames the vendor apps write on AE00-gated firmware. */
export const AE01_INIT = new Uint8Array([0xfe, 0xdc, 0xba, 0xc0, 0x06, 0x00, 0x02, 0x01, 0x01, 0xef])
export const AE01_PASS = new Uint8Array([0x02, 0x70, 0x61, 0x73, 0x73]) // "\x02pass"

export interface ExtendedResult {
  slot: number
  weightKg: number
  /** Ten segment impedances in ohm, as measured / as corrected by the scale (EIGHT_CHANNEL_ORDER). */
  original: number[]
  adjusted: number[]
  fatPct: number
  heartRate: number
  bmi: number
  waterPct: number
  /** % of body weight when the ready frame says so (bit 0 of 0x14 [3]), else kg. */
  muscle: number
  visceralFat: number
  bodyAge: number
  bmrKcal: number
  proteinPct: number
  heartIndex: number
  /** Same unit rule as muscle. */
  bone: number
  leanMassPct: number
  subcutaneousFatPct: number
  skeletalMusclePct: number
  score: number
  bodyShape: number
}

const u16le = (d: ArrayLike<number>, i: number) => d[i] | (d[i + 1] << 8)
const tenth = (d: ArrayLike<number>, i: number) => u16le(d, i) / 10

/**
 * Decode a one-part 0xB1 (119 bytes, `b1 77 01 01 ..`), layout per the vendor SDK:
 *   [4] slot  [5..6] weight/100  [7..26] measured ch/10 Ω  [27..46] corrected ch/10 Ω
 *   [47..48] fat/10 %  [49] heart rate  [51..52] BMI/10  [53..54] water/10 %
 *   [55..56] muscle/10  [57] visceral  [58] body age  [59..60] BMR  [61..62] protein/10 %
 *   [63] heart index/10  [64..65] bone/10  [66..67] lean/10 %  [68..69] subcut fat/10 %
 *   [70..71] skeletal muscle/10 %  [72..73] score/10  [74] body shape
 * Values are LE u16 unless noted. Null for anything else.
 */
export function decodeExtendedResult(f: ArrayLike<number>): ExtendedResult | null {
  if (f.length !== 119 || f[0] !== RESULT_OPCODE_B1 || f[1] !== f.length) return null
  if (f[2] !== 0x01 || f[3] !== 0x01 || !hasValidSumChecksum(f)) return null
  const ch = (from: number) => Array.from({ length: 10 }, (_, i) => tenth(f, from + 2 * i))
  return {
    slot: f[4],
    weightKg: u16le(f, 5) / 100,
    original: ch(7),
    adjusted: ch(27),
    fatPct: tenth(f, 47),
    heartRate: f[49],
    bmi: tenth(f, 51),
    waterPct: tenth(f, 53),
    muscle: tenth(f, 55),
    visceralFat: f[57],
    bodyAge: f[58],
    bmrKcal: u16le(f, 59),
    proteinPct: tenth(f, 61),
    heartIndex: f[63] / 10,
    bone: tenth(f, 64),
    leanMassPct: tenth(f, 66),
    subcutaneousFatPct: tenth(f, 68),
    skeletalMusclePct: tenth(f, 70),
    score: tenth(f, 72),
    bodyShape: f[74],
  }
}

/**
 * Join a split 0xB1 (`b1 <len> <count> <index> <payload> <cs>` per part) back into
 * the one-part frame decodeExtendedResult reads. Null unless the parts are complete,
 * in order, and each closes under its checksum.
 */
export function joinExtendedResultParts(parts: readonly Uint8Array[]): Uint8Array | null {
  if (!parts.length) return null
  const count = parts[0].length > 2 ? parts[0][2] : 0
  if (count !== parts.length) return null
  const record: number[] = []
  for (const [i, p] of parts.entries()) {
    if (p.length < 6 || p[0] !== RESULT_OPCODE_B1 || p[1] !== p.length) return null
    if (p[2] !== count || p[3] !== i + 1 || !hasValidSumChecksum(p)) return null
    for (let at = 4; at < p.length - 1; at++) record.push(p[at])
    if (record.length > EXTENDED_RESULT_RECORD_LEN) return null
  }
  if (record.length !== EXTENDED_RESULT_RECORD_LEN) return null
  return withChecksum([RESULT_OPCODE_B1, EXTENDED_RESULT_RECORD_LEN + 5, 0x01, 0x01, ...record])
}
