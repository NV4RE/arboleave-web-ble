import type { ScaleComposition, ScaleResult } from './ble/types'

export interface Profile {
  heightCm: number
  age: number
  sex: 'male' | 'female'
  unit: 'kg' | 'lb'
  /** User slot on the scale (8-electrode QN scales) and the key it is registered with. */
  scaleSlot: number
  scaleUserKey: number
  /** Rough current weight; used to start a weigh-in until a reading is saved. */
  approxWeightKg: number
}

export interface Measurement extends ScaleResult {
  id: string
  timestamp: number
  device: string
}

export interface Metrics {
  bmi: number
  bmiCategory: string
  bodyFatPct?: number
  fatMassKg?: number
  leanMassKg?: number
  waterPct?: number
  bmrKcal: number
  /** true when body-composition values are our estimate rather than from the scale */
  estimated: boolean
  /** Everything the scale computed itself, when it did. */
  scale?: ScaleComposition
}

export const KG_PER_LB = 0.45359237

export function formatWeight(kg: number, unit: 'kg' | 'lb', digits = 1) {
  const v = unit === 'lb' ? kg / KG_PER_LB : kg
  return `${v.toFixed(digits)} ${unit}`
}

export function toUnit(kg: number, unit: 'kg' | 'lb') {
  return unit === 'lb' ? kg / KG_PER_LB : kg
}

function bmiCategory(bmi: number) {
  if (bmi < 18.5) return 'Underweight'
  if (bmi < 25) return 'Normal'
  if (bmi < 30) return 'Overweight'
  return 'Obese'
}

/**
 * Derives body metrics. Uses on-scale values when present; otherwise estimates
 * body composition from impedance with the Sun et al. (2003) BIA equations for
 * fat-free mass, which are population averages — treat them as trends, not diagnoses.
 */
export function computeMetrics(m: ScaleResult, p: Profile): Metrics {
  const h = p.heightCm / 100
  const bmi = m.bmi ?? m.weightKg / (h * h)
  const male = p.sex === 'male'

  // Body composition measured and computed by the scale itself (8-electrode scales).
  const c = m.composition
  if (c) {
    const fatMassKg = (m.weightKg * c.fatPct) / 100
    return {
      bmi: c.bmi || bmi,
      bmiCategory: bmiCategory(c.bmi || bmi),
      bodyFatPct: c.fatPct,
      fatMassKg,
      leanMassKg: m.weightKg - fatMassKg,
      waterPct: c.waterPct,
      bmrKcal: c.bmrKcal,
      estimated: false,
      scale: c,
    }
  }

  let bodyFatPct = m.bodyFatPct
  let estimated = false
  let leanMassKg: number | undefined

  if (bodyFatPct === undefined && m.impedance && m.impedance > 100 && m.impedance < 1500) {
    const h2r = (p.heightCm * p.heightCm) / m.impedance
    const ffm = male
      ? -10.68 + 0.65 * h2r + 0.26 * m.weightKg + 0.02 * m.impedance
      : -9.53 + 0.69 * h2r + 0.17 * m.weightKg + 0.02 * m.impedance
    const pct = ((m.weightKg - ffm) / m.weightKg) * 100
    if (pct > 2 && pct < 65) {
      bodyFatPct = pct
      leanMassKg = ffm
      estimated = true
    }
  }

  if (bodyFatPct !== undefined && leanMassKg === undefined) {
    leanMassKg = m.weightKg * (1 - bodyFatPct / 100)
  }
  const fatMassKg = bodyFatPct !== undefined ? m.weightKg - (leanMassKg ?? 0) : undefined
  // Total body water is ~73% of fat-free mass.
  const waterPct =
    m.waterMassKg !== undefined
      ? (m.waterMassKg / m.weightKg) * 100
      : leanMassKg !== undefined
        ? ((leanMassKg * 0.73) / m.weightKg) * 100
        : undefined

  // Katch–McArdle when lean mass is known, otherwise Mifflin–St Jeor.
  const bmrKcal =
    m.bmrKcal ??
    (leanMassKg !== undefined
      ? 370 + 21.6 * leanMassKg
      : 10 * m.weightKg + 6.25 * p.heightCm - 5 * p.age + (male ? 5 : -161))

  return {
    bmi,
    bmiCategory: bmiCategory(bmi),
    bodyFatPct,
    fatMassKg,
    leanMassKg,
    waterPct,
    bmrKcal,
    estimated,
  }
}
