/**
 * JieLi RCSP authentication for QN scales that gate data behind the AE00 service.
 *
 * The scale sends `0x00 || challenge[16]` on AE02 and expects `0x01 || response[16]`
 * on AE01, where response = Bluetooth E1(LINK_KEY, challenge, ADDR_CONSTANT)
 * (SAFER+ based, Bluetooth Core spec Vol 2 Part H §6).
 *
 * Ported from ble-scale-sync (GPL-3.0), src/scales/qn-scale/jieli-auth.ts, which
 * credits the constants and ten verified challenge/response pairs to an HCI
 * capture in its issue #235. Checked here against the spec's E1 vectors and those
 * captured pairs (jieli.test.ts).
 */

const EXP45 = (() => {
  const exp = new Array<number>(256)
  let v = 1
  for (let i = 0; i < 256; i++) {
    exp[i] = v === 256 ? 0 : v
    v = (45 * v) % 257
  }
  return exp
})()

const LOG45 = (() => {
  const log = new Array<number>(256).fill(0)
  for (let i = 0; i < 256; i++) log[EXP45[i]] = i
  return log
})()

const XOR_POS = [0, 3, 4, 7, 8, 11, 12, 15]
const ADD_POS = [1, 2, 5, 6, 9, 10, 13, 14]
const PERM = [8, 11, 12, 15, 2, 1, 6, 5, 10, 9, 14, 13, 0, 7, 4, 3]
const OFFSET_OPS: Array<['+' | '^', number]> = [
  ['+', 233], ['^', 229], ['+', 223], ['^', 193], ['+', 179], ['^', 167], ['+', 149], ['^', 131],
  ['^', 233], ['+', 229], ['^', 223], ['+', 193], ['^', 179], ['+', 167], ['^', 149], ['+', 131],
]

function keyAddOdd(d: Uint8Array, k: Uint8Array) {
  for (const i of XOR_POS) d[i] ^= k[i]
  for (const i of ADD_POS) d[i] = (d[i] + k[i]) & 0xff
}
function keyAddEven(d: Uint8Array, k: Uint8Array) {
  for (const i of XOR_POS) d[i] = (d[i] + k[i]) & 0xff
  for (const i of ADD_POS) d[i] ^= k[i]
}
function nonlinear(d: Uint8Array) {
  for (const i of XOR_POS) d[i] = EXP45[d[i]]
  for (const i of ADD_POS) d[i] = LOG45[d[i]]
}
function pht(d: Uint8Array) {
  for (let i = 0; i < 8; i++) {
    const x = d[2 * i]
    const y = d[2 * i + 1]
    d[2 * i] = (2 * x + y) & 0xff
    d[2 * i + 1] = (x + y) & 0xff
  }
}
function linear(d: Uint8Array) {
  pht(d)
  for (let s = 0; s < 3; s++) {
    const t = d.slice()
    for (let i = 0; i < 16; i++) d[i] = t[PERM[i]]
    pht(d)
  }
}
function roundKeys(key: Uint8Array): Uint8Array[] {
  const reg = new Array<number>(17)
  let parity = 0
  for (let i = 0; i < 16; i++) {
    reg[i] = key[i]
    parity ^= key[i]
  }
  reg[16] = parity & 0xff
  const keys: Uint8Array[] = []
  for (let ki = 1; ki <= 17; ki++) {
    if (ki === 1) {
      keys.push(new Uint8Array(reg.slice(0, 16)))
    } else {
      const t = new Uint8Array(16)
      for (let i = 0; i < 16; i++) {
        const bias = EXP45[EXP45[(17 * ki + i + 1) & 0xff]]
        let idx = ki - 1 + i
        if (idx >= 17) idx -= 17
        t[i] = (reg[idx] + bias) & 0xff
      }
      keys.push(t)
    }
    for (let i = 0; i < 17; i++) reg[i] = (((reg[i] << 3) & 0xff) | (reg[i] >> 5)) & 0xff
  }
  return keys
}
function ar(key: Uint8Array, plain: Uint8Array, feedPlaintextAtRound3: boolean): Uint8Array {
  const k = roundKeys(key)
  const d = plain.slice()
  for (let round = 1; round <= 8; round++) {
    if (feedPlaintextAtRound3 && round === 3) keyAddOdd(d, plain)
    keyAddOdd(d, k[2 * round - 2])
    nonlinear(d)
    keyAddEven(d, k[2 * round - 1])
    linear(d)
  }
  keyAddOdd(d, k[16])
  return d
}
function offsetKey(key: Uint8Array): Uint8Array {
  const o = new Uint8Array(16)
  for (let i = 0; i < 16; i++) {
    const [op, v] = OFFSET_OPS[i]
    o[i] = op === '+' ? (key[i] + v) & 0xff : key[i] ^ v
  }
  return o
}

/** Bluetooth E1 (16 bytes: SRES || ACO). */
export function e1(key: Uint8Array, rand: Uint8Array, addr: Uint8Array): Uint8Array {
  if (key.length !== 16 || rand.length !== 16 || addr.length !== 6) throw new Error('E1: bad input length')
  const t = ar(key, rand, false)
  for (let i = 0; i < 16; i++) t[i] = (t[i] ^ rand[i]) & 0xff
  for (let i = 0; i < 16; i++) t[i] = (t[i] + addr[i % 6]) & 0xff
  return ar(offsetKey(key), t, true)
}

const fromHex = (h: string) => new Uint8Array(h.match(/../g)!.map((x) => parseInt(x, 16)))
const LINK_KEY = fromHex('06775f87918dd423005df1d8cf0c142b')
const ADDR_CONSTANT = fromHex('112233332211')

export const isJieliChallenge = (d: Uint8Array) => d.length === 17 && d[0] === 0x00

/** AE01 answer `0x01 || E1(...)` for a 17-byte AE02 challenge (or bare 16-byte body). */
export function jieliAuthResponse(challenge: Uint8Array): Uint8Array {
  const body = challenge.length === 17 ? challenge.subarray(1) : challenge
  if (body.length !== 16) throw new Error('JieLi challenge must be 16 bytes')
  const out = new Uint8Array(17)
  out[0] = 0x01
  out.set(e1(LINK_KEY, body, ADDR_CONSTANT), 1)
  return out
}
