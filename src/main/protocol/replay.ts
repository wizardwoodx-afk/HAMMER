/**
 * SelfImpulse protocol layer — anti-replay primitives.
 *
 * Two mechanisms live here, both standalone and socket-free:
 *
 * - {@link ReplayWindow}: the sliding sequence window for datagram-style
 *   secure channels (the classic IPsec/RFC 4303 semantics, adapted to full
 *   u64 sequence numbers). It is a non-mutating `inspect` plus a mutating
 *   `accept`, so a session can authenticate a frame FIRST and only then record
 *   its sequence number: an attacker cannot poison the window with forged
 *   frames that never decrypt.
 *
 * - {@link NonceCache}: a bounded seen-set for handshake nonces. One cache is
 *   meant to be shared across handshake responder instances (a per-instance
 *   cache would forget every nonce the moment the handshake object is
 *   dropped), while the bound keeps a long-lived process from growing without
 *   limit.
 *
 * Neither type touches key material; both are O(1)-ish fixed-shape operations.
 */

import { SelfImpulseError } from '@shared/sovereign'
import { toHex } from '../ciphercore'

/** Accepted sequence-number input: a safe integer or a full u64 bigint. */
export type SequenceInput = number | bigint

/** Verdict of a window membership check. */
export type ReplayVerdict = 'fresh' | 'duplicate' | 'stale' | 'ahead'

/** Largest supported window width (bits). */
export const REPLAY_WINDOW_MAX_SIZE = 1024

/** Default window width for protocol sessions. */
export const REPLAY_WINDOW_DEFAULT_SIZE = 64

function toSequence(value: SequenceInput): bigint {
  if (typeof value === 'bigint') {
    if (value < 0n || value > 0xffff_ffff_ffff_ffffn) {
      throw new SelfImpulseError('INVALID_INPUT', 'sequence number out of u64 range', {
        details: { value: value.toString() }
      })
    }
    return value
  }
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'sequence number must be a non-negative safe integer or a u64 bigint')
  }
  return BigInt(value)
}

/**
 * Sliding-window anti-replay filter over the u64 sequence space.
 *
 * The window is empty until the first accepted sequence; the first sequence
 * may be any u64 value (channels do not have to start at 1). `bit i` of the
 * internal bitmap means "sequence `highest - i` was accepted", for
 * `i` in `[0, size)`.
 *
 * Verdicts:
 * - `fresh`     — new sequence, inside the window or a bounded forward jump
 * - `duplicate` — exactly this sequence was already accepted (a replay)
 * - `stale`     — below the window bottom: unrecoverably old
 * - `ahead`     — more than one window width beyond the frontier: rejected so
 *                 an attacker cannot rocket the window forward and make every
 *                 legitimate in-flight frame "stale"
 */
export class ReplayWindow {
  readonly #size: number
  readonly #sizeBig: bigint
  #highest: bigint | null = null
  #bitmap = 0n
  #accepted = 0
  #lastVerdict: ReplayVerdict | null = null

  constructor(size: number = REPLAY_WINDOW_DEFAULT_SIZE) {
    if (!Number.isSafeInteger(size) || size < 1 || size > REPLAY_WINDOW_MAX_SIZE) {
      throw new SelfImpulseError('INVALID_INPUT', 'ReplayWindow: size out of range', {
        details: { size, min: 1, max: REPLAY_WINDOW_MAX_SIZE }
      })
    }
    this.#size = size
    this.#sizeBig = BigInt(size)
  }

  /** Window width in sequence positions. */
  get size(): number {
    return this.#size
  }

  /** Non-mutating membership check. Never throws for in-range input. */
  inspect(sequence: SequenceInput): ReplayVerdict {
    const seq = toSequence(sequence)
    if (this.#highest === null) return 'fresh'
    if (seq > this.#highest) {
      return seq - this.#highest > this.#sizeBig ? 'ahead' : 'fresh'
    }
    const back = this.#highest - seq
    if (back >= this.#sizeBig) return 'stale'
    return (this.#bitmap & (1n << back)) !== 0n ? 'duplicate' : 'fresh'
  }

  /**
   * Mutating accept: applies {@link inspect} and records the sequence when the
   * verdict is `fresh`. Returns true iff accepted. The last verdict is kept
   * for the caller's typed error details.
   */
  accept(sequence: SequenceInput): boolean {
    const verdict = this.inspect(sequence)
    if (verdict !== 'fresh') {
      this.#lastVerdict = verdict
      return false
    }
    this.#lastVerdict = null
    const seq = toSequence(sequence)
    if (this.#highest === null) {
      this.#highest = seq
      this.#bitmap = 1n
    } else if (seq > this.#highest) {
      const shift = seq - this.#highest
      this.#bitmap = ((this.#bitmap << shift) | 1n) & this.#mask()
      this.#highest = seq
    } else {
      this.#bitmap |= 1n << (this.#highest - seq)
    }
    this.#accepted++
    return true
  }

  /** Verdict of the most recent rejected accept (null after a success). */
  lastVerdict(): ReplayVerdict | null {
    return this.#lastVerdict
  }

  /** Highest accepted sequence, or null while the window is empty. */
  highest(): bigint | null {
    return this.#highest
  }

  /** Total sequences accepted so far. */
  acceptedCount(): number {
    return this.#accepted
  }

  /** Whether a sequence is inside the window and marked accepted. */
  has(sequence: SequenceInput): boolean {
    const seq = toSequence(sequence)
    if (this.#highest === null || seq > this.#highest) return false
    const back = this.#highest - seq
    if (back >= this.#sizeBig) return false
    return (this.#bitmap & (1n << back)) !== 0n
  }

  #mask(): bigint {
    return (1n << this.#sizeBig) - 1n
  }
}

/** Default capacity of a handshake nonce cache. */
export const NONCE_CACHE_DEFAULT_CAPACITY = 1024

/** Largest allowed nonce-cache capacity. */
export const NONCE_CACHE_MAX_CAPACITY = 1 << 20

/**
 * Bounded set of observed handshake nonces (insertion-ordered, oldest
 * evicted on overflow).
 *
 * The eviction policy is deliberate: an attacker flooding the cache with
 * fresh nonces can only evict genuine entries once the bound is reached, so
 * the capacity is a trade-off between memory and the replay horizon. A cache
 * shared across responder instances is what makes the check meaningful across
 * connections.
 */
export class NonceCache {
  readonly #seen = new Map<string, true>()
  readonly #capacity: number

  constructor(capacity: number = NONCE_CACHE_DEFAULT_CAPACITY) {
    if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > NONCE_CACHE_MAX_CAPACITY) {
      throw new SelfImpulseError('INVALID_INPUT', 'NonceCache: capacity out of range', {
        details: { capacity, min: 1, max: NONCE_CACHE_MAX_CAPACITY }
      })
    }
    this.#capacity = capacity
  }

  /** Capacity in entries. */
  get capacity(): number {
    return this.#capacity
  }

  /**
   * Records a nonce. Returns false when it was already present (a replay);
   * the entry is refreshed to the newest position in that case so an active
   * replay attempt cannot push a live nonce out of the cache.
   */
  record(nonce: Uint8Array): boolean {
    if (!(nonce instanceof Uint8Array) || nonce.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'NonceCache: nonce must be a non-empty Uint8Array')
    }
    const key = toHex(nonce)
    if (this.#seen.has(key)) {
      this.#seen.delete(key)
      this.#seen.set(key, true)
      return false
    }
    while (this.#seen.size >= this.#capacity) {
      const oldest = this.#seen.keys().next().value
      if (oldest === undefined) break
      this.#seen.delete(oldest)
    }
    this.#seen.set(key, true)
    return true
  }

  /** Whether a nonce was recorded (does not refresh or evict). */
  has(nonce: Uint8Array): boolean {
    return this.#seen.has(toHex(nonce))
  }

  /** Current entries. */
  size(): number {
    return this.#seen.size
  }
}
