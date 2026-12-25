/**
 * frameGuard.ts - screen frame change detection, size caps and backpressure.
 *
 * PURPOSE: the voice + screen loop is fed a continuous stream of screen
 * frames, far faster than any planner can consume them. The guard decides
 * which frames are worth keeping:
 *
 *  - DEDUPE / CHANGE DETECTION: a frame identical to the last accepted (or
 *    last pending) frame is dropped. Equality is an exact sha256 over the
 *    frame geometry plus its image bytes - deterministic, not a heuristic.
 *  - SIZE CAPS: frames above a byte ceiling or a dimension ceiling are
 *    refused before they can be hashed into memory.
 *  - BACKPRESSURE: at most ONE frame is pending. When a changed frame
 *    arrives inside the minimum interval, the newest frame replaces the
 *    pending one (latest wins) and the coalesced count rises - the queue is
 *    bounded by construction, never by how fast the consumer runs.
 *
 * `take()` is the consumer side: it hands out the pending frame and commits
 * it as accepted, so the same frame can never be delivered twice.
 *
 * Imports only ./contracts - zero external dependencies.
 */

import { createHash } from 'node:crypto'
import type { ScreenFrame } from './contracts'

/** Default byte ceiling for one frame image (4 MiB). */
export const DEFAULT_MAX_FRAME_BYTES = 4 * 1024 * 1024
/** Default ceiling for either frame dimension. */
export const DEFAULT_MAX_FRAME_DIMENSION = 8_192
/** Default minimum spacing between accepted frames (0 = no throttle). */
export const DEFAULT_MIN_FRAME_INTERVAL_MS = 0

export interface FrameGuardOptions {
  readonly maxFrameBytes?: number
  readonly maxDimension?: number
  readonly minIntervalMs?: number
}

export type FrameDecisionReason =
  | 'initial'
  | 'changed'
  | 'unchanged'
  | 'too-large'
  | 'throttled'

export interface FrameDecision {
  readonly accepted: boolean
  readonly reason: FrameDecisionReason
}

/** Deterministic counters for one guarded capture session. */
export interface FrameGuardReport {
  readonly seen: number
  readonly accepted: number
  readonly deduped: number
  readonly refusedOversize: number
  readonly throttled: number
  /** Throttled frames that replaced an older pending frame. */
  readonly coalesced: number
  readonly pending: boolean
}

export class FrameGuard {
  private readonly maxFrameBytes: number
  private readonly maxDimension: number
  private readonly minIntervalMs: number
  private lastAcceptedHash: string | null = null
  private lastAcceptedAt: number | null = null
  private pendingFrame: ScreenFrame | null = null
  private pendingHash: string | null = null
  private seen = 0
  private accepted = 0
  private deduped = 0
  private refusedOversize = 0
  private throttled = 0
  private coalesced = 0

  constructor(opts: FrameGuardOptions = {}) {
    this.maxFrameBytes = opts.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES
    this.maxDimension = opts.maxDimension ?? DEFAULT_MAX_FRAME_DIMENSION
    this.minIntervalMs = opts.minIntervalMs ?? DEFAULT_MIN_FRAME_INTERVAL_MS
    if (!Number.isFinite(this.maxFrameBytes) || this.maxFrameBytes < 1) {
      throw new Error('FrameGuard: maxFrameBytes must be a finite number >= 1')
    }
    if (!Number.isFinite(this.maxDimension) || this.maxDimension < 1) {
      throw new Error('FrameGuard: maxDimension must be a finite number >= 1')
    }
    if (!Number.isFinite(this.minIntervalMs) || this.minIntervalMs < 0) {
      throw new Error('FrameGuard: minIntervalMs must be a finite number >= 0')
    }
  }

  /** Exact content hash: sha256 over geometry and every image byte. */
  static hashFrame(frame: ScreenFrame): string {
    const hash = createHash('sha256')
    hash.update(`${frame.width}x${frame.height}:${frame.image.byteLength}:`)
    hash.update(frame.image)
    return hash.digest('hex')
  }

  /** Offer one captured frame. Never grows without bound. */
  consider(frame: ScreenFrame): FrameDecision {
    this.seen++
    if (
      !Number.isFinite(frame.width) ||
      !Number.isFinite(frame.height) ||
      frame.width < 1 ||
      frame.height < 1 ||
      frame.width > this.maxDimension ||
      frame.height > this.maxDimension ||
      frame.image.byteLength > this.maxFrameBytes
    ) {
      this.refusedOversize++
      return { accepted: false, reason: 'too-large' }
    }
    const hash = FrameGuard.hashFrame(frame)
    if (hash === this.lastAcceptedHash || hash === this.pendingHash) {
      this.deduped++
      return { accepted: false, reason: 'unchanged' }
    }
    if (
      this.minIntervalMs > 0 &&
      this.lastAcceptedAt !== null &&
      frame.at - this.lastAcceptedAt < this.minIntervalMs
    ) {
      // Backpressure: one pending slot, latest frame wins.
      if (this.pendingFrame !== null) this.coalesced++
      this.pendingFrame = frame
      this.pendingHash = hash
      this.throttled++
      return { accepted: false, reason: 'throttled' }
    }
    const reason: FrameDecisionReason = this.lastAcceptedHash === null ? 'initial' : 'changed'
    this.lastAcceptedHash = hash
    this.lastAcceptedAt = frame.at
    this.pendingFrame = null
    this.pendingHash = null
    this.accepted++
    return { accepted: true, reason }
  }

  /** The pending (throttled) frame, if any - without consuming it. */
  peekPending(): ScreenFrame | null {
    return this.pendingFrame
  }

  /**
   * Consume the pending frame. It is committed as accepted here, so it can
   * never be delivered twice.
   */
  take(): ScreenFrame | null {
    const frame = this.pendingFrame
    if (frame === null) return null
    this.pendingFrame = null
    this.lastAcceptedHash = this.pendingHash
    this.lastAcceptedAt = frame.at
    this.pendingHash = null
    this.accepted++
    return frame
  }

  report(): FrameGuardReport {
    return {
      seen: this.seen,
      accepted: this.accepted,
      deduped: this.deduped,
      refusedOversize: this.refusedOversize,
      throttled: this.throttled,
      coalesced: this.coalesced,
      pending: this.pendingFrame !== null,
    }
  }

  reset(): void {
    this.lastAcceptedHash = null
    this.lastAcceptedAt = null
    this.pendingFrame = null
    this.pendingHash = null
    this.seen = 0
    this.accepted = 0
    this.deduped = 0
    this.refusedOversize = 0
    this.throttled = 0
    this.coalesced = 0
  }
}
