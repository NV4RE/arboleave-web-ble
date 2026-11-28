import { AutoConnectError, ScaleConnection, type ConnectionState } from './ble/scale'
import type { LiveReading, LogDirection, ScaleResult } from './ble/types'
import { hex } from './ble/util'
import type { Measurement, Profile } from './health'
import { loadMeasurements, loadProfile, saveMeasurements, saveProfile } from './storage'

export type Step = 'intro' | 'connect' | 'collect'

export type AutoConnectStatus =
  | 'off'
  | 'waiting' // watching for the remembered scale to wake up
  | 'unsupported' // browser lacks getDevices()
  | 'no-device' // nothing remembered / permission not granted yet
  | 'error'

const DEVICE_KEY = 'scale.deviceId.v1'
const AUTO_KEY = 'scale.autoConnect.v1'

export interface LogEntry {
  t: number
  dir: LogDirection
  message: string
  hex?: string
}

/** Readings arriving within this window with a similar weight are one weigh-in. */
const MERGE_WINDOW_MS = 90_000
const MERGE_TOLERANCE_KG = 0.3
const MAX_LOG = 500

class AppState {
  rememberedDeviceId = $state<string | null>(localStorage.getItem(DEVICE_KEY))
  /** Returning users (a scale was connected before) start on the Connect page. */
  step = $state<Step>(localStorage.getItem(DEVICE_KEY) ? 'connect' : 'intro')
  autoConnectEnabled = $state(localStorage.getItem(AUTO_KEY) !== 'false')
  autoStatus = $state<AutoConnectStatus>('off')
  autoDeviceName = $state('')
  private autoAbort: AbortController | null = null
  connection = $state<ConnectionState>('idle')
  deviceName = $state('')
  deviceModel = $state('')
  protocol = $state('')
  battery = $state<number | undefined>()
  live = $state<LiveReading | null>(null)
  lastResultAt = $state(0)
  error = $state('')
  notice = $state('')
  log = $state<LogEntry[]>([])
  measurements = $state<Measurement[]>(loadMeasurements())
  profile = $state<Profile>(loadProfile())
  autoSave = $state(true)
  userDisconnected = $state(false)
  #autoReconnect = $state(true)
  get autoReconnect() {
    return this.#autoReconnect
  }
  set autoReconnect(v: boolean) {
    this.#autoReconnect = v
    this.scale.autoReconnect = v
  }

  private pending: ScaleResult | null = null

  scale = new ScaleConnection(
    {
      state: (s) => {
        this.connection = s
        if (s === 'connected') {
          this.step = 'collect'
          this.notice = ''
          this.autoStatus = 'off'
          const id = this.scale.deviceId
          if (id) {
            this.rememberedDeviceId = id
            localStorage.setItem(DEVICE_KEY, id)
          }
          this.userDisconnected = false
        }
      },
      deviceInfo: (i) => {
        this.deviceName = i.name
        this.deviceModel = i.model ?? ''
        this.protocol = i.protocol
        this.battery = i.battery
      },
      live: (r) => {
        this.live = r
      },
      result: (r) => this.onResult(r),
      notice: (msg) => {
        this.notice = msg
      },
      log: (dir, message, bytes) => this.addLog(dir, message, bytes),
    },
    () => ({
      unit: this.profile.unit,
      user: {
        sex: this.profile.sex,
        age: this.profile.age,
        heightCm: this.profile.heightCm,
        slot: this.profile.scaleSlot,
        key: this.profile.scaleUserKey,
        anchorKg: this.measurements.at(-1)?.weightKg ?? this.profile.approxWeightKg,
      },
    }),
  )

  addLog(dir: LogDirection, message: string, bytes?: Uint8Array) {
    const entry: LogEntry = { t: Date.now(), dir, message, hex: bytes ? hex(bytes) : undefined }
    this.log = [...this.log.slice(-(MAX_LOG - 1)), entry]
  }

  private onResult(r: ScaleResult) {
    if (r.timestamp !== undefined) return this.addHistorical(r as ScaleResult & { timestamp: number })
    this.lastResultAt = Date.now()
    this.pending = { ...(this.pending ?? {}), ...stripUndefined(r) } as ScaleResult
    if (this.autoSave) this.commit()
  }

  /** Save (or merge into the most recent) measurement. */
  commit() {
    const r = this.pending ?? (this.live?.stable ? { weightKg: this.live.weightKg } : null)
    if (!r) return
    const now = Date.now()
    const last = this.measurements.at(-1)
    if (
      last &&
      now - last.timestamp < MERGE_WINDOW_MS &&
      Math.abs(last.weightKg - r.weightKg) < MERGE_TOLERANCE_KG
    ) {
      Object.assign(last, stripUndefined(r))
      this.measurements = [...this.measurements]
    } else {
      this.measurements = [
        ...this.measurements,
        { ...r, id: crypto.randomUUID(), timestamp: now, device: this.deviceName || 'scale' },
      ]
    }
    this.pending = null
    saveMeasurements($state.snapshot(this.measurements))
  }

  /** A reading the scale stored earlier; insert it at its own time unless we already have it. */
  private addHistorical(r: ScaleResult & { timestamp: number }) {
    if (this.measurements.some((m) => Math.abs(m.timestamp - r.timestamp) < 60_000)) return
    const { timestamp, ...rest } = r
    const list = [
      ...this.measurements,
      { ...rest, id: crypto.randomUUID(), timestamp, device: this.deviceName || 'scale' },
    ]
    list.sort((a, b) => a.timestamp - b.timestamp)
    this.measurements = list
    saveMeasurements($state.snapshot(this.measurements))
  }

  deleteMeasurement(id: string) {
    this.measurements = this.measurements.filter((m) => m.id !== id)
    saveMeasurements($state.snapshot(this.measurements))
  }

  clearMeasurements() {
    this.measurements = []
    saveMeasurements([])
  }

  importMeasurements(list: Measurement[]) {
    const known = new Set(this.measurements.map((m) => m.id))
    const merged = [...this.measurements, ...list.filter((m) => m.weightKg > 0 && !known.has(m.id))]
    merged.sort((a, b) => a.timestamp - b.timestamp)
    this.measurements = merged
    saveMeasurements($state.snapshot(this.measurements))
  }

  updateProfile(p: Partial<Profile>) {
    this.profile = { ...this.profile, ...p }
    saveProfile($state.snapshot(this.profile))
  }

  setAutoConnect(on: boolean) {
    this.autoConnectEnabled = on
    localStorage.setItem(AUTO_KEY, String(on))
    if (on) void this.startAutoConnect()
    else this.stopAutoConnect()
  }

  /** Wait for the remembered scale to wake up and connect to it, no picker needed. */
  async startAutoConnect() {
    if (!this.autoConnectEnabled || this.autoAbort || this.scale.connected) return
    const ctrl = new AbortController()
    this.autoAbort = ctrl
    this.error = ''
    try {
      await this.scale.autoConnect(this.rememberedDeviceId, ctrl.signal, (name) => {
        this.autoDeviceName = name
        this.autoStatus = 'waiting'
      })
    } catch (e) {
      if ((e as DOMException).name === 'AbortError') {
        this.autoStatus = 'off'
      } else if (e instanceof AutoConnectError) {
        this.autoStatus = e.reason === 'no-device' ? 'no-device' : 'unsupported'
      } else {
        this.autoStatus = 'error'
        this.error = `Auto-connect failed: ${(e as Error).message}`
        this.addLog('error', this.error)
      }
    } finally {
      if (this.autoAbort === ctrl) this.autoAbort = null
    }
  }

  stopAutoConnect() {
    this.autoAbort?.abort()
    this.autoAbort = null
    if (this.autoStatus === 'waiting') this.autoStatus = 'off'
  }

  forgetDevice() {
    this.stopAutoConnect()
    this.rememberedDeviceId = null
    localStorage.removeItem(DEVICE_KEY)
    this.autoStatus = 'no-device'
  }

  async connect(acceptAllDevices: boolean) {
    this.stopAutoConnect()
    this.error = ''
    try {
      await this.scale.request({ acceptAllDevices })
    } catch (e) {
      this.error = (e as Error).message
      this.addLog('error', this.error)
    }
  }

  async reconnect() {
    this.error = ''
    try {
      await this.scale.reconnect()
    } catch (e) {
      this.error = `Reconnect failed: ${(e as Error).message}. Step on the scale to wake it, then try again.`
      this.addLog('error', this.error)
    }
  }

  /** Parse "a0 0d 02 …" (checksum optional via `autoChecksum`) and write it to the scale. */
  async sendHex(text: string, autoChecksum: boolean) {
    const parts = text.trim().split(/[\s,:]+/).filter(Boolean)
    const bytes = parts.map((p) => parseInt(p.replace(/^0x/i, ''), 16))
    if (!bytes.length || bytes.some((b) => isNaN(b) || b < 0 || b > 255)) {
      throw new Error('Enter bytes as hex, e.g. "22 06 ff 00 03"')
    }
    if (autoChecksum) bytes.push(bytes.reduce((a, b) => a + b, 0) & 0xff)
    await this.scale.sendRaw(new Uint8Array(bytes))
  }

  disconnect() {
    this.userDisconnected = true
    this.scale.disconnect()
    this.live = null
  }
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>
}

export const app = new AppState()
