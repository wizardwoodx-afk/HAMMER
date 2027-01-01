/**
 * SelfImpulse protocol layer — keepalive scheduling and dead-peer detection.
 *
 * Pure logic, socket-free and fully clock-injectable: the host decides how
 * ping payloads travel (normally sealed in session heartbeat frames), while
 * this monitor decides WHEN to ping and WHETHER the peer is dead.
 *
 * - **Negotiation.** Both ends advertise a keepalive interval; the lower
 *   (more frequent) wins via {@link negotiateHeartbeatInterval}.
 * - **RTT estimation.** An EWMA over ping→pong samples with the TCP
 *   convention α = 1/8, measured entirely on the injected clock.
 * - **Jitter tolerance.** A pong counts while it arrives within
 *   `timeoutMs + jitterToleranceMs`; dead-peer detection waits out the same
 *   grace, so transient scheduling jitter cannot flap a healthy link.
 * - **Dead peer.** With at least one ping outstanding and no pong inside the
 *   effective timeout, `tick()` fires the `onDeadPeer` callback exactly once,
 *   re-arming only after a pong proves recovery.
 *
 * Ping and pong payloads are four bytes: a u32 correlation id echoed
 * verbatim. No timestamps cross the wire — clocks are not trusted, so RTT is
 * computed locally around the outstanding-ping bookkeeping.
 */

import { SelfImpulseError } from '@shared/sovereign'
import { readU32be, u32be } from './wire'

/** Ping/pong payload size: `[id:4]`. */
export const HEARTBEAT_PAYLOAD_LEN = 4

/** TCP-convention EWMA smoothing factor. */
export const DEFAULT_EWMA_ALPHA = 0.125

/** Default dead-peer multiplier over the keepalive interval. */
export const DEFAULT_TIMEOUT_MULTIPLIER = 3

/** Smallest jitter grace. */
export const MIN_JITTER_TOLERANCE_MS = 25

export interface HeartbeatOptions {
  /** Negotiated keepalive interval in ms (> 0). */
  readonly intervalMs: number
  /** Dead threshold in ms. Default 3 × intervalMs. */
  readonly timeoutMs?: number
  /** Late-pong grace in ms. Default max(intervalMs / 2, 25). */
  readonly jitterToleranceMs?: number
  /** EWMA smoothing factor in (0, 1]. Default 0.125. */
  readonly ewmaAlpha?: number
  /** Injectable clock. Default `Date.now`. */
  readonly now?: () => number
}

export interface DeadPeerInfo {
  /** When the verdict fired (injected clock). */
  readonly at: number
  /** Time of the last pong received before the verdict. */
  readonly lastPongAt: number
  /** Pings still unanswered at verdict time. */
  readonly outstandingPings: number
}

/**
 * Picks the shared keepalive interval from both endpoints' offers: the lower
 * interval is the conservative one (more frequent pings).
 */
export function negotiateHeartbeatInterval(ours: number, theirs: number): number {
  if (!Number.isSafeInteger(ours) || ours <= 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'our keepalive interval must be a positive integer', {
      details: { ours }
    })
  }
  if (!Number.isSafeInteger(theirs) || theirs <= 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'their keepalive interval must be a positive integer', {
      details: { theirs }
    })
  }
  return Math.min(ours, theirs)
}

function parsePingId(payload: Uint8Array): number | null {
  if (!(payload instanceof Uint8Array) || payload.length !== HEARTBEAT_PAYLOAD_LEN) return null
  const id = readU32be(payload, 0)
  return id === 0 ? null : id
}

/** Keepalive monitor for one session. */
export class HeartbeatMonitor {
  readonly #intervalMs: number
  readonly #timeoutMs: number
  readonly #jitterToleranceMs: number
  readonly #alpha: number
  readonly #now: () => number
  readonly #onDeadPeer?: (info: DeadPeerInfo) => void

  readonly #outstanding = new Map<number, number>()
  #pingCounter = 0
  #rttEwma: number | null = null
  #lastPongAt: number
  #nextPingAt: number
  #deadFired = false
  #matchedPongs = 0
  #droppedPongs = 0

  constructor(opts: HeartbeatOptions, onDeadPeer?: (info: DeadPeerInfo) => void) {
    if (!Number.isSafeInteger(opts?.intervalMs) || opts.intervalMs <= 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'keepalive interval must be a positive integer')
    }
    this.#intervalMs = opts.intervalMs
    this.#timeoutMs = opts.timeoutMs ?? opts.intervalMs * DEFAULT_TIMEOUT_MULTIPLIER
    if (!Number.isSafeInteger(this.#timeoutMs) || this.#timeoutMs <= this.#intervalMs) {
      throw new SelfImpulseError('INVALID_INPUT', 'dead-peer timeout must exceed the keepalive interval', {
        details: { timeoutMs: this.#timeoutMs, intervalMs: this.#intervalMs }
      })
    }
    this.#jitterToleranceMs =
      opts.jitterToleranceMs ?? Math.max(Math.floor(this.#intervalMs / 2), MIN_JITTER_TOLERANCE_MS)
    if (!Number.isSafeInteger(this.#jitterToleranceMs) || this.#jitterToleranceMs < 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'jitter tolerance must be a non-negative integer')
    }
    this.#alpha = opts.ewmaAlpha ?? DEFAULT_EWMA_ALPHA
    if (typeof this.#alpha !== 'number' || this.#alpha <= 0 || this.#alpha > 1) {
      throw new SelfImpulseError('INVALID_INPUT', 'EWMA alpha must be in (0, 1]', {
        details: { alpha: this.#alpha }
      })
    }
    this.#now = opts.now ?? Date.now
    this.#onDeadPeer = onDeadPeer
    const t0 = this.#now()
    this.#lastPongAt = t0
    this.#nextPingAt = t0
  }

  /** Absolute clock time when the next ping should be sent. */
  nextPingDue(): number {
    return this.#nextPingAt
  }

  /**
   * Produce the next ping payload and record it as outstanding. The caller
   * transmits the bytes and schedules the next call at `nextPingDue()`.
   */
  sendPing(): Uint8Array {
    this.#pingCounter = (this.#pingCounter + 1) >>> 0
    if (this.#pingCounter === 0) this.#pingCounter = 1 // id 0 is reserved
    const id = this.#pingCounter
    const now = this.#now()
    this.#outstanding.set(id, now)
    this.#nextPingAt = now + this.#intervalMs
    return u32be(id)
  }

  /**
   * Feed a pong payload. Returns true when it matched an outstanding ping
   * (updating the RTT estimate); false for malformed, unknown or too-late
   * pongs (a late answer proves liveness but must not corrupt the estimate).
   */
  handlePong(payload: Uint8Array): boolean {
    const id = parsePingId(payload)
    if (id === null) {
      this.#droppedPongs++
      return false
    }
    const sentAt = this.#outstanding.get(id)
    if (sentAt === undefined) {
      this.#droppedPongs++
      return false
    }
    const sample = this.#now() - sentAt
    if (sample < 0 || sample > this.#timeoutMs + this.#jitterToleranceMs) {
      this.#droppedPongs++
      return false
    }
    this.#outstanding.delete(id)
    this.#matchedPongs++
    this.#lastPongAt = this.#now()
    this.#deadFired = false
    this.#rttEwma = this.#rttEwma === null ? sample : this.#alpha * sample + (1 - this.#alpha) * this.#rttEwma
    return true
  }

  /** Build the pong for an inbound ping payload (id echoed verbatim). */
  pongFor(payload: Uint8Array): Uint8Array | null {
    const id = parsePingId(payload)
    return id === null ? null : u32be(id)
  }

  /**
   * Dead-peer detection. Fires the constructor callback exactly once while
   * pings are outstanding and no pong arrived within timeout + jitter.
   */
  tick(): 'healthy' | 'dead' {
    if (this.#deadFired) return 'dead'
    if (this.#outstanding.size === 0) return 'healthy'
    const now = this.#now()
    if (now - this.#lastPongAt > this.#timeoutMs + this.#jitterToleranceMs) {
      this.#deadFired = true
      this.#onDeadPeer?.({ at: now, lastPongAt: this.#lastPongAt, outstandingPings: this.#outstanding.size })
      return 'dead'
    }
    return 'healthy'
  }

  /** Current RTT estimate in ms, or null before the first matched pong. */
  rttEstimateMs(): number | null {
    return this.#rttEwma
  }

  /** Pings sent and not yet answered. */
  outstandingCount(): number {
    return this.#outstanding.size
  }

  /** Clock time of the last matched pong (constructor time before any). */
  lastPongAtMs(): number {
    return this.#lastPongAt
  }

  /** Pongs that matched an outstanding ping. */
  matchedPongCount(): number {
    return this.#matchedPongs
  }

  /** Pongs discarded as malformed, unknown or late. */
  droppedPongCount(): number {
    return this.#droppedPongs
  }
}
