/**
 * FrameDiffer — decides whether a captured screen frame is worth sending to
 * the planner.
 *
 * Hashing: `hashFrame` is a deterministic sha256 over the frame dimensions,
 * the PNG byte length, and sampled blocks of the PNG bytes. The PNG is walked
 * in blocks of {@link FRAME_HASH_BLOCK_BYTES} bytes; every
 * {@link FRAME_HASH_SAMPLE_EVERY_BLOCKS}-th block is fed into the hash. Two
 * frames that differ only inside unsampled blocks therefore hash identically
 * (by design — this is a cheap change detector, not a content fingerprint),
 * while any change inside a sampled block changes the hash.
 */
import { createHash } from 'node:crypto'
import type { ScreenFrame } from '@shared/proceeder/core'

export const FRAME_HASH_BLOCK_BYTES = 1024
export const FRAME_HASH_SAMPLE_EVERY_BLOCKS = 8

export interface FrameDifferConfig {
  /** Minimum milliseconds between two *sent* frames. 0 disables throttling. */
  minIntervalMs?: number
  /** Clock used when a frame carries no usable `takenAt`. */
  now?: () => number
}

export interface FrameConsiderResult {
  send: boolean
  /** `initial-frame` | `changed-frame` | `unchanged-frame` | `throttled` */
  reason: string
}

export class FrameDiffer {
  framesSeen = 0
  framesSent = 0
  framesSkipped = 0
  lastSentHash: string | null = null

  readonly minIntervalMs: number
  private readonly nowFn: () => number
  private lastSentAt: number | null = null
  private pending: ScreenFrame | null = null

  constructor(config?: FrameDifferConfig | number) {
    if (typeof config === 'number') {
      this.minIntervalMs = config
      this.nowFn = () => Date.now()
    } else {
      this.minIntervalMs = config?.minIntervalMs ?? 0
      this.nowFn = config?.now ?? (() => Date.now())
    }
    if (!Number.isFinite(this.minIntervalMs) || this.minIntervalMs < 0) {
      throw new Error(`FrameDiffer minIntervalMs must be a finite number >= 0, got ${this.minIntervalMs}`)
    }
  }

  /**
   * Deterministic sampled-block hash: sha256 hex over
   * `${width}x${height}:${byteLength}:` followed by every
   * {@link FRAME_HASH_SAMPLE_EVERY_BLOCKS}-th block of {@link FRAME_HASH_BLOCK_BYTES} bytes.
   */
  static hashFrame(png: Uint8Array, width: number, height: number): string {
    const hash = createHash('sha256')
    hash.update(`${width}x${height}:${png.byteLength}:`)
    const stride = FRAME_HASH_BLOCK_BYTES * FRAME_HASH_SAMPLE_EVERY_BLOCKS
    for (let offset = 0; offset < png.byteLength; offset += stride) {
      hash.update(png.subarray(offset, Math.min(offset + FRAME_HASH_BLOCK_BYTES, png.byteLength)))
    }
    return hash.digest('hex')
  }

  /** The most recent throttled frame, coalesced (latest wins), if any. */
  get pendingFrame(): ScreenFrame | null {
    return this.pending
  }

  /** Take (and clear) the coalesced pending frame. */
  takePending(): ScreenFrame | null {
    const pending = this.pending
    this.pending = null
    return pending
  }

  reset(): void {
    this.framesSeen = 0
    this.framesSent = 0
    this.framesSkipped = 0
    this.lastSentHash = null
    this.lastSentAt = null
    this.pending = null
  }

  private frameHash(frame: ScreenFrame): string {
    if (typeof frame.hash === 'string' && frame.hash.length > 0) return frame.hash
    return FrameDiffer.hashFrame(frame.png, frame.width, frame.height)
  }

  private frameTime(frame: ScreenFrame): number {
    return Number.isFinite(frame.takenAt) ? frame.takenAt : this.nowFn()
  }

  private decide(frame: ScreenFrame): FrameConsiderResult {
    const hash = this.frameHash(frame)
    if (this.lastSentHash === null) return { send: true, reason: 'initial-frame' }
    if (hash === this.lastSentHash) return { send: false, reason: 'unchanged-frame' }
    if (this.minIntervalMs > 0 && this.lastSentAt !== null) {
      if (this.frameTime(frame) - this.lastSentAt < this.minIntervalMs) {
        return { send: false, reason: 'throttled' }
      }
    }
    return { send: true, reason: 'changed-frame' }
  }

  /** Pure prediction of {@link consider} without mutating counters/state. */
  wouldSend(frame: ScreenFrame): boolean {
    return this.decide(frame).send
  }

  consider(frame: ScreenFrame): FrameConsiderResult {
    this.framesSeen++
    const decision = this.decide(frame)
    if (!decision.send) {
      this.framesSkipped++
      if (decision.reason === 'throttled') {
        // Coalesce: only the latest throttled frame is retained.
        this.pending = frame
      }
      return decision
    }
    this.framesSent++
    this.lastSentHash = this.frameHash(frame)
    this.lastSentAt = this.frameTime(frame)
    this.pending = null
    return decision
  }
}
