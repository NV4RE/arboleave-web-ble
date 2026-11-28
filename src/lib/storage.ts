import { computeMetrics, type Measurement, type Profile } from './health'

const MEASUREMENTS_KEY = 'scale.measurements.v1'
const PROFILE_KEY = 'scale.profile.v1'

export const DEFAULT_PROFILE: Profile = {
  heightCm: 170,
  age: 30,
  sex: 'male',
  unit: 'kg',
  scaleSlot: 1,
  scaleUserKey: 1000,
  approxWeightKg: 75,
}

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

export const loadMeasurements = () => read<Measurement[]>(MEASUREMENTS_KEY, [])
export const saveMeasurements = (m: Measurement[]) =>
  localStorage.setItem(MEASUREMENTS_KEY, JSON.stringify(m))

export const loadProfile = () => ({ ...DEFAULT_PROFILE, ...read<Partial<Profile>>(PROFILE_KEY, {}) })
export const saveProfile = (p: Profile) => localStorage.setItem(PROFILE_KEY, JSON.stringify(p))

function download(name: string, mime: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: mime }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  URL.revokeObjectURL(url)
}

const stamp = () => new Date().toISOString().slice(0, 10)

export function exportJson(measurements: Measurement[], profile: Profile) {
  download(`scale-data-${stamp()}.json`, 'application/json', JSON.stringify({ profile, measurements }, null, 2))
}

export function exportCsv(measurements: Measurement[], profile: Profile) {
  const header = [
    'date',
    'weight_kg',
    'bmi',
    'body_fat_pct',
    'lean_mass_kg',
    'water_pct',
    'bmr_kcal',
    'impedance_ohm',
    'muscle_kg',
    'skeletal_muscle_pct',
    'visceral_fat',
    'subcutaneous_fat_pct',
    'protein_pct',
    'bone_kg',
    'body_age',
    'body_score',
    'estimated',
    'device',
  ]
  const f = (n: number | undefined, d = 2) => (n === undefined ? '' : n.toFixed(d))
  const rows = measurements.map((m) => {
    const x = computeMetrics(m, profile)
    return [
      new Date(m.timestamp).toISOString(),
      f(m.weightKg),
      f(x.bmi, 1),
      f(x.bodyFatPct, 1),
      f(x.leanMassKg),
      f(x.waterPct, 1),
      f(x.bmrKcal, 0),
      m.impedance ?? '',
      f(x.scale?.muscleKg),
      f(x.scale?.skeletalMusclePct, 1),
      x.scale?.visceralFat ?? '',
      f(x.scale?.subcutaneousFatPct, 1),
      f(x.scale?.proteinPct, 1),
      f(x.scale?.boneKg),
      x.scale?.bodyAge ?? '',
      f(x.scale?.score, 0),
      x.estimated,
      `"${m.device.replace(/"/g, '""')}"`,
    ].join(',')
  })
  download(`scale-data-${stamp()}.csv`, 'text/csv', [header.join(','), ...rows].join('\n'))
}
