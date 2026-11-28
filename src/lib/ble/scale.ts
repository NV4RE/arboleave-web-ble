import { explorerProtocol } from './protocols/explorer'
import { qnProtocol } from './protocols/qn'
import { standardProtocol } from './protocols/standard'
import type { ProtocolContext, ScaleProtocol } from './types'
import { shortUuid } from './util'

export const PROTOCOLS: ScaleProtocol[] = [qnProtocol, standardProtocol, explorerProtocol]

/**
 * Web Bluetooth only exposes services listed here (or in the filters), so this
 * list covers the standard health services plus the vendor services used by
 * common cheap smart-scale chipsets (Yolanda/QN, Chipsea, etc.).
 */
const OPTIONAL_SERVICES: BluetoothServiceUUID[] = [
  0x181d, // Weight Scale
  0x181b, // Body Composition
  0x181c, // User Data
  0x180a, // Device Information
  0x180f, // Battery
  0x1805, // Current Time
  0xffe0, // QN type 1
  0xfff0, // QN type 2 / Chipsea / generic vendor
  0xffb0,
  0xffc0,
  0xffd0,
  0xfee7,
  0xae00, // second vendor channel seen on Arboleaf 8-electrode (AE01 write / AE02 notify)
]

const NAME_PREFIXES = ['QN', 'Arboleaf', 'arboleaf', 'Yolanda', 'CS20', 'Chipsea']

export interface ConnectOptions {
  acceptAllDevices: boolean
}

export type ConnectionState = 'idle' | 'requesting' | 'connecting' | 'connected' | 'disconnected'

export interface ScaleCallbacks extends Omit<ProtocolContext, 'unit' | 'user'> {
  state(s: ConnectionState): void
  deviceInfo(info: { name: string; protocol: string; battery?: number; model?: string }): void
}

export class AutoConnectError extends Error {
  constructor(public reason: 'unsupported' | 'no-getdevices' | 'no-device') {
    super(reason)
  }
}

function abortableSleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(t)
      reject(new DOMException('Auto-connect cancelled', 'AbortError'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/** Resolve on the device's next advertisement (i.e. the scale woke up). */
function waitForAdvertisement(device: BluetoothDevice, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const watch = new AbortController()
    const done = () => {
      device.removeEventListener('advertisementreceived', onAdvert)
      signal.removeEventListener('abort', onAbort)
      watch.abort()
    }
    const onAdvert = () => {
      done()
      resolve()
    }
    const onAbort = () => {
      done()
      reject(new DOMException('Auto-connect cancelled', 'AbortError'))
    }
    if (signal.aborted) return onAbort()
    device.addEventListener('advertisementreceived', onAdvert)
    signal.addEventListener('abort', onAbort, { once: true })
    device.watchAdvertisements({ signal: watch.signal }).catch((e: Error) => {
      done()
      reject(e)
    })
  })
}

export function bluetoothSupport(): { ok: boolean; reason?: string } {
  if (!window.isSecureContext) {
    return { ok: false, reason: 'This page must be served over HTTPS (or http://localhost).' }
  }
  if (!('bluetooth' in navigator)) {
    return {
      ok: false,
      reason:
        'This browser does not support Web Bluetooth. Use Chrome, Edge or Opera on desktop/Android (Safari and Firefox are not supported; on iOS use the Bluefy browser).',
    }
  }
  return { ok: true }
}

export class ScaleConnection {
  private device: BluetoothDevice | null = null
  private manualDisconnect = false
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  autoReconnect = true

  constructor(
    private cb: ScaleCallbacks,
    private getSettings: () => Pick<ProtocolContext, 'unit' | 'user'>,
  ) {}

  private cmdWriter: ((bytes: Uint8Array) => Promise<void>) | null = null

  /** Send raw bytes to the scale's command characteristic (debugging). */
  async sendRaw(bytes: Uint8Array) {
    if (!this.cmdWriter) throw new Error('Not connected (or this driver has no command channel)')
    await this.cmdWriter(bytes)
  }

  get connected() {
    return !!this.device?.gatt?.connected
  }

  /** Must be called from a user gesture (button click) — this opens the browser's device picker. */
  async request(opts: ConnectOptions) {
    const support = bluetoothSupport()
    if (!support.ok) throw new Error(support.reason)

    // getAvailability() gives false negatives on some platforms (notably Linux), so
    // only warn here and let requestDevice() produce the authoritative error.
    const available = await navigator.bluetooth.getAvailability?.().catch(() => true)
    if (available === false) {
      this.cb.log('info', 'browser reports no Bluetooth adapter; trying anyway…')
    }

    this.cb.state('requesting')
    let device: BluetoothDevice
    try {
      device = await navigator.bluetooth.requestDevice(
        opts.acceptAllDevices
          ? { acceptAllDevices: true, optionalServices: OPTIONAL_SERVICES }
          : {
              filters: [
                ...NAME_PREFIXES.map((namePrefix) => ({ namePrefix })),
                { services: [0x181d] },
                { services: [0x181b] },
                { services: [0xffe0] },
                { services: [0xfff0] },
              ],
              optionalServices: OPTIONAL_SERVICES,
            },
      )
    } catch (e) {
      this.cb.state(this.connected ? 'connected' : 'idle')
      const err = e as DOMException
      if (/adapter|not available|unavailable/i.test(err.message)) {
        throw new Error(
          'Bluetooth adapter not available. Turn Bluetooth on. On Linux, make sure the BlueZ service is running: sudo systemctl enable --now bluetooth',
        )
      }
      if (err.name === 'NotFoundError') {
        throw new Error('No device selected. Make sure the scale is awake (step on it) and try again.')
      }
      throw e
    }

    this.useDevice(device)
    await this.connect()
  }

  private useDevice(device: BluetoothDevice) {
    if (this.device === device) return
    this.detach()
    this.device = device
    device.addEventListener('gattserverdisconnected', this.onDisconnected)
  }

  /** The id of the paired device (stable per site), to find it again with getDevices(). */
  get deviceId() {
    return this.device?.id ?? null
  }

  /**
   * Connect without the device picker, to a scale this site was given permission
   * for before. Waits until the scale wakes up (advertises), then connects.
   * Resolves when connected; rejects with AbortError when `signal` aborts.
   */
  async autoConnect(rememberedId: string | null, signal: AbortSignal, onWaiting: (name: string) => void) {
    if (!bluetoothSupport().ok) throw new AutoConnectError('unsupported')
    if (typeof navigator.bluetooth.getDevices !== 'function') throw new AutoConnectError('no-getdevices')
    const devices = await navigator.bluetooth.getDevices()
    const device =
      devices.find((d) => d.id === rememberedId) ??
      devices.find((d) => NAME_PREFIXES.some((p) => d.name?.startsWith(p)))
    if (!device) throw new AutoConnectError('no-device')

    this.useDevice(device)
    onWaiting(device.name ?? 'scale')
    this.cb.log('info', `auto-connect: waiting for ${device.name ?? device.id} to wake up…`)

    if (typeof device.watchAdvertisements === 'function') {
      await waitForAdvertisement(device, signal)
      this.cb.log('info', 'auto-connect: scale is advertising')
      await this.connect()
      return
    }
    // No advertisement watching: keep trying to connect until it works or we're cancelled.
    for (;;) {
      if (signal.aborted) throw new DOMException('Auto-connect cancelled', 'AbortError')
      try {
        await this.connect()
        return
      } catch {
        this.cb.state('idle')
        await abortableSleep(3000, signal)
      }
    }
  }

  private async connect() {
    const device = this.device
    if (!device?.gatt) throw new Error('Device has no GATT server')
    this.manualDisconnect = false
    this.cb.state('connecting')
    this.cb.log('info', `connecting to ${device.name ?? device.id}…`)

    const server = await device.gatt.connect()
    const services = await server.getPrimaryServices()
    const uuids = services.map((s) => s.uuid)
    this.cb.log('info', `services: ${uuids.map(shortUuid).join(', ') || '(none visible)'}`)

    const protocol = PROTOCOLS.find((p) => p.matches(uuids)) ?? explorerProtocol
    this.cb.log('info', `using driver: ${protocol.name}`)

    const info = await this.readDeviceInfo(server)
    this.cb.deviceInfo({ name: device.name ?? 'Unknown scale', protocol: protocol.name, ...info })

    this.cmdWriter = null
    await protocol.start(server, {
      ...this.cb,
      ...this.getSettings(),
      registerWriter: (w) => (this.cmdWriter = w),
    })
    this.cb.state('connected')
  }

  private async readDeviceInfo(server: BluetoothRemoteGATTServer) {
    const out: { battery?: number; model?: string } = {}
    const dec = new TextDecoder()
    try {
      const svc = await server.getPrimaryService(0x180f)
      const v = await (await svc.getCharacteristic(0x2a19)).readValue()
      out.battery = v.getUint8(0)
    } catch {
      /* not exposed */
    }
    try {
      const svc = await server.getPrimaryService(0x180a)
      const parts: string[] = []
      for (const id of [0x2a29, 0x2a24]) {
        const v = await (await svc.getCharacteristic(id)).readValue().catch(() => null)
        if (v) parts.push(dec.decode(v).replace(/\0/g, '').trim())
      }
      if (parts.length) out.model = parts.filter(Boolean).join(' ')
    } catch {
      /* not exposed */
    }
    return out
  }

  private onDisconnected = () => {
    this.cb.state('disconnected')
    this.cb.log('info', 'disconnected')
    // Most scales power off a few seconds after a measurement. Keep trying so the
    // next weigh-in is picked up automatically once the scale wakes again.
    if (!this.manualDisconnect && this.autoReconnect) this.scheduleReconnect(2000)
  }

  private scheduleReconnect(delay: number) {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null
      if (this.manualDisconnect || this.connected || !this.device) return
      try {
        await this.connect()
      } catch {
        this.cb.state('disconnected')
        this.scheduleReconnect(Math.min(delay * 1.5, 10000))
      }
    }, delay)
  }

  async reconnect() {
    if (!this.device) throw new Error('No device paired yet')
    await this.connect()
  }

  disconnect() {
    this.manualDisconnect = true
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.device?.gatt?.disconnect()
    this.cb.state('disconnected')
  }

  private detach() {
    if (this.device) {
      this.device.removeEventListener('gattserverdisconnected', this.onDisconnected)
      if (this.device.gatt?.connected) this.device.gatt.disconnect()
    }
  }
}
