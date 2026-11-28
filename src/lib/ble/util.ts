/** Expand a 16-bit SIG short UUID to its full 128-bit form (as Web Bluetooth reports it). */
export function uuid16(short: number): string {
  return `0000${short.toString(16).padStart(4, '0')}-0000-1000-8000-00805f9b34fb`
}

export function shortUuid(full: string): string {
  const m = /^0000([0-9a-f]{4})-0000-1000-8000-00805f9b34fb$/i.exec(full)
  return m ? `0x${m[1].toUpperCase()}` : full
}

export function toBytes(view: DataView): Uint8Array {
  return new Uint8Array(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength))
}

export function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' ')
}

/** 8-bit additive checksum (sum of bytes, truncated). */
export function sum8(bytes: ArrayLike<number>, end = bytes.length): number {
  let s = 0
  for (let i = 0; i < end; i++) s += bytes[i]
  return s & 0xff
}

/**
 * Serialises GATT operations. Chrome throws "GATT operation already in progress"
 * if two writes/reads overlap, so every write goes through one queue.
 */
export function createQueue() {
  let tail: Promise<unknown> = Promise.resolve()
  return <T>(op: () => Promise<T>): Promise<T> => {
    const next = tail.then(op, op)
    tail = next.catch(() => undefined)
    return next
  }
}

export async function writeChar(c: BluetoothRemoteGATTCharacteristic, bytes: Uint8Array) {
  const buf = bytes.slice().buffer
  if (c.properties.writeWithoutResponse && !c.properties.write) {
    await c.writeValueWithoutResponse(buf)
  } else {
    await c.writeValueWithResponse(buf)
  }
}
