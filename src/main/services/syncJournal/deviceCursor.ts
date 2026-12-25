/**
 * Device cursors: what this device knows about each peer, kept sealed.
 *
 * Per peer device:
 *
 * - `recv` - per stream, the highest foreign seq this device validated
 *   (what we hold of theirs). Advanced by every validated record, winner or
 *   LWW loser: knowing a record is not applying it.
 * - `ack` - per stream, the highest local seq that peer applied (what they
 *   hold of ours), learned from their `appliedThrough` statements and
 *   max-merged - a reordered response can never regress it.
 * - `sendSeq` - the outbound exchange counter. It is reserved and persisted
 *   BEFORE a message is sent: a crash burns a number instead of reusing one.
 * - `peerSeq` - the highest inbound exchange seq accepted from that peer. A
 *   message at or below it is a replay and is refused; only authenticated
 *   messages advance it (the exchange opens the sealed body first).
 *
 * Storage: one sealed document at `<root>/sync-journal/device-cursors.json`
 * (`SealedJsonFile`: AEAD + fsync'd atomic writes). A document that fails
 * authentication or its structural guard is refused loudly and left
 * byte-for-byte untouched - cursors are never silently reset. `reset(peer)` is
 * the explicit recovery after a peer legitimately loses its counter state.
 */
import { join } from 'node:path'
import { getPaths } from '../../paths'
import { SealedJsonFile, type SyncJournalKeySource } from './crypto'
import { SyncJournalError } from './errors'
import { DEVICE_ID_PATTERN, SYNC_STREAM_PATTERN } from './journal'

/** One peer's cursor record. */
export interface DeviceCursors {
  readonly deviceId: string
  readonly recv: Readonly<Record<string, number>>
  readonly ack: Readonly<Record<string, number>>
  readonly sendSeq: number
  readonly peerSeq: number
  readonly updatedAt: number
}

interface DeviceCursorDoc {
  readonly v: 1
  readonly devices: Readonly<Record<string, DeviceCursors>>
}

function isCursorMap(value: unknown): value is Record<string, number> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  return Object.entries(value).every(
    ([stream, seq]) =>
      SYNC_STREAM_PATTERN.test(stream) && typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 0
  )
}

function isDeviceCursors(value: unknown): value is DeviceCursors {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  if (typeof record['deviceId'] !== 'string' || !DEVICE_ID_PATTERN.test(record['deviceId'])) return false
  if (!isCursorMap(record['recv']) || !isCursorMap(record['ack'])) return false
  for (const field of ['sendSeq', 'peerSeq', 'updatedAt'] as const) {
    const n = record[field]
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) return false
  }
  return true
}

function isDeviceCursorDoc(value: unknown): value is DeviceCursorDoc {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  if (record['v'] !== 1) return false
  const devices = record['devices']
  if (typeof devices !== 'object' || devices === null || Array.isArray(devices)) return false
  for (const [deviceId, cursors] of Object.entries(devices)) {
    if (!isDeviceCursors(cursors)) return false
    // Map key vs record identity drift is tampering, not a merge question.
    if (cursors.deviceId !== deviceId) return false
  }
  return true
}

const EMPTY_DOC: DeviceCursorDoc = { v: 1, devices: {} }

function emptyCursors(deviceId: string): DeviceCursors {
  return { deviceId, recv: {}, ack: {}, sendSeq: 0, peerSeq: 0, updatedAt: 0 }
}

function checkDeviceId(deviceId: unknown): string {
  if (typeof deviceId !== 'string' || !DEVICE_ID_PATTERN.test(deviceId)) {
    throw new SyncJournalError('syncJournal/invalid-entry', 'device id does not match the device id pattern', {
      field: 'deviceId'
    })
  }
  return deviceId
}

function checkCursorMap(cursors: unknown, field: string): Record<string, number> {
  if (!isCursorMap(cursors)) {
    throw new SyncJournalError('syncJournal/invalid-entry', `${field} must map stream names to non-negative safe integers`, {
      field
    })
  }
  return { ...cursors }
}

export interface DeviceCursorStoreOptions {
  /** Data root; defaults to the profile root (resolved lazily). */
  readonly rootDir?: string
  readonly keySource: SyncJournalKeySource
  /** Epoch-ms clock for `updatedAt` (default `Date.now`). */
  readonly clock?: () => number
}

/**
 * The durable cursor table. Every mutation is a serialized read-modify-write
 * of the sealed document, so concurrent exchanges for different peers cannot
 * lose each other's update.
 */
export class DeviceCursorStore {
  private readonly rootDirOverride: string | undefined
  private readonly keySource: SyncJournalKeySource
  private readonly clock: () => number
  private fileInstance: SealedJsonFile<DeviceCursorDoc> | null = null
  private queue: Promise<unknown> = Promise.resolve()

  constructor(options: DeviceCursorStoreOptions) {
    if (options === null || typeof options !== 'object' || options.keySource === undefined) {
      throw new SyncJournalError('syncJournal/invalid-entry', 'DeviceCursorStore needs an options object with a keySource')
    }
    this.rootDirOverride = options.rootDir
    this.keySource = options.keySource
    this.clock = options.clock ?? (() => Date.now())
  }

  private file(): SealedJsonFile<DeviceCursorDoc> {
    if (this.fileInstance === null) {
      this.fileInstance = new SealedJsonFile<DeviceCursorDoc>({
        path: join(this.rootDirOverride ?? getPaths().root, 'sync-journal', 'device-cursors.json'),
        keySource: this.keySource,
        purpose: 'cursors',
        scope: 'device-cursors',
        isValid: isDeviceCursorDoc
      })
    }
    return this.fileInstance
  }

  /** The sealed document path (health checks and tests). */
  get path(): string {
    return this.file().path
  }

  private async load(): Promise<DeviceCursorDoc> {
    return (await this.file().read()) ?? EMPTY_DOC
  }

  private async mutate<R>(change: (devices: Record<string, DeviceCursors>) => R): Promise<R> {
    const run = this.queue.then(async () => {
      const doc = await this.load()
      const devices: Record<string, DeviceCursors> = { ...doc.devices }
      const result = change(devices)
      await this.file().write({ v: 1, devices })
      return result
    })
    this.queue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  /** One peer's cursors (zeros when never seen). */
  async get(deviceId: string): Promise<DeviceCursors> {
    const id = checkDeviceId(deviceId)
    return (await this.load()).devices[id] ?? emptyCursors(id)
  }

  /** Max-merge receive cursors for a peer (never regresses). */
  async mergeRecv(deviceId: string, cursors: Readonly<Record<string, number>>): Promise<DeviceCursors> {
    const id = checkDeviceId(deviceId)
    const incoming = checkCursorMap(cursors, 'recv')
    return this.mutate((devices) => {
      const current = devices[id] ?? emptyCursors(id)
      const recv: Record<string, number> = { ...current.recv }
      for (const [stream, seq] of Object.entries(incoming)) {
        recv[stream] = Math.max(recv[stream] ?? 0, seq)
      }
      const next: DeviceCursors = { ...current, recv, updatedAt: this.clock() }
      devices[id] = next
      return next
    })
  }

  /** Max-merge ack cursors for a peer (never regresses). */
  async mergeAck(deviceId: string, cursors: Readonly<Record<string, number>>): Promise<DeviceCursors> {
    const id = checkDeviceId(deviceId)
    const incoming = checkCursorMap(cursors, 'ack')
    return this.mutate((devices) => {
      const current = devices[id] ?? emptyCursors(id)
      const ack: Record<string, number> = { ...current.ack }
      for (const [stream, seq] of Object.entries(incoming)) {
        ack[stream] = Math.max(ack[stream] ?? 0, seq)
      }
      const next: DeviceCursors = { ...current, ack, updatedAt: this.clock() }
      devices[id] = next
      return next
    })
  }

  /**
   * Reserve the next outbound exchange seq for a peer. Persisted before the
   * caller sends: a crash burns the number, it never reuses it.
   */
  async nextSendSeq(deviceId: string): Promise<number> {
    const id = checkDeviceId(deviceId)
    return this.mutate((devices) => {
      const current = devices[id] ?? emptyCursors(id)
      const sendSeq = current.sendSeq + 1
      devices[id] = { ...current, sendSeq, updatedAt: this.clock() }
      return sendSeq
    })
  }

  /**
   * Accept one authenticated inbound seq from a peer. Strictly monotonic:
   * at or below the stored value is a replay (refused). Call only AFTER the
   * message authenticated - an unauthenticated header must never burn a seq.
   */
  async acceptPeerSeq(deviceId: string, seq: number): Promise<number> {
    const id = checkDeviceId(deviceId)
    if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq <= 0) {
      throw new SyncJournalError('syncJournal/invalid-entry', 'peer seq must be a positive safe integer', {
        field: 'seq'
      })
    }
    return this.mutate((devices) => {
      const current = devices[id] ?? emptyCursors(id)
      if (seq <= current.peerSeq) {
        throw new SyncJournalError('syncJournal/replay', `peer seq ${seq} is not above the accepted ${current.peerSeq}`, {
          deviceId: id,
          seq,
          accepted: current.peerSeq
        })
      }
      devices[id] = { ...current, peerSeq: seq, updatedAt: this.clock() }
      return seq
    })
  }

  /** Every peer's cursors, copied (deterministic key order). */
  async snapshot(): Promise<Record<string, DeviceCursors>> {
    const doc = await this.load()
    const out: Record<string, DeviceCursors> = {}
    for (const deviceId of Object.keys(doc.devices).sort()) {
      out[deviceId] = doc.devices[deviceId] as DeviceCursors
    }
    return out
  }

  /**
   * Explicit recovery: forget one peer's cursors (e.g. the peer legitimately
   * lost its counter state). Never automatic - a silent reset would forget a
   * replay defence.
   */
  async reset(deviceId: string): Promise<boolean> {
    const id = checkDeviceId(deviceId)
    return this.mutate((devices) => {
      const existed = devices[id] !== undefined
      delete devices[id]
      return existed
    })
  }
}
