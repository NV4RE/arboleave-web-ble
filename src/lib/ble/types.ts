/** A live (possibly unstable) reading while the user is standing on the scale. */
export interface LiveReading {
  weightKg: number
  stable: boolean
}

/** A finished reading as reported by the scale. Fields the scale doesn't send stay undefined. */
export interface ScaleResult {
  weightKg: number
  /** Raw bio-impedance in ohms (if the scale measured it). */
  impedance?: number
  /** Values some scales compute on-device (standard Body Composition service). */
  bodyFatPct?: number
  musclePct?: number
  waterMassKg?: number
  bmrKcal?: number
  bmi?: number
  /** Unix ms; set for readings the scale stored while offline. */
  timestamp?: number
  /** Body composition computed by the scale itself (8-electrode QN scales). */
  composition?: ScaleComposition
  /** 8-electrode segment impedances in ohm, order: LH, RH, LF, RF, trunk × 20/100 kHz. */
  segments?: { original: number[]; adjusted: number[] }
}

export interface ScaleComposition {
  fatPct: number
  waterPct: number
  muscleKg: number
  musclePct: number
  boneKg: number
  visceralFat: number
  bodyAge: number
  bmrKcal: number
  proteinPct: number
  leanMassPct: number
  subcutaneousFatPct: number
  skeletalMusclePct: number
  /** The vendor app's 0–100 body score. */
  score: number
  bodyShape: number
  bmi: number
  heartRate?: number
}

export type LogDirection = 'rx' | 'tx' | 'info' | 'error'

/** What a protocol driver can report back to the app. */
export interface ProtocolContext {
  live(reading: LiveReading): void
  result(result: ScaleResult): void
  log(dir: LogDirection, message: string, bytes?: Uint8Array): void
  /** Preferred unit on the scale display. */
  unit: 'kg' | 'lb'
  /** User data some scales need before they measure body composition. */
  user: {
    sex: 'male' | 'female'
    age: number
    heightCm: number
    /** User slot on the scale (1–8) and the key it was registered with (vendor app: 1000). */
    slot: number
    key: number
    /** Last known weight; 8-electrode QN scales only start a weigh-in near this value. */
    anchorKg: number
  }
  /** Short user-facing message (shown in the live panel). */
  notice?(message: string): void
  /** Drivers with a command channel register it so the packet log can send raw bytes. */
  registerWriter?(write: (bytes: Uint8Array) => Promise<void>): void
}

export interface ScaleProtocol {
  id: string
  name: string
  /** Return true if this driver can talk to a device exposing these service UUIDs. */
  matches(serviceUuids: string[]): boolean
  start(server: BluetoothRemoteGATTServer, ctx: ProtocolContext): Promise<void>
}
