/**
 * SelfImpulse — challenge-response defenses.
 *
 * {@link PowService} issues SHA-256 proof-of-work puzzles: a nonce is valid
 * when the digest of a domain-separated preimage has at least `difficultyBits`
 * leading zero bits, so expected work doubles per bit. The cryptographic
 * check is stateless, but an in-memory ledger bounds its use: challenges
 * expire, carry a maximum attempt count, and each solved nonce is burned so a
 * captured solution cannot be replayed.
 *
 * {@link Tarpit} is the gentler sibling: hostile clients get progressively
 * longer delays per strike (exponential, capped, jittered), reset after a
 * quiet period or a solved challenge. Both take an injectable clock and the
 * tarpit an injectable random source, so every delay is exactly assertable in
 * tests.
 */

import { randomBytes } from 'node:crypto'
import { SelfImpulseError } from '@shared/contracts'
import { resolveClock, type Clock } from './clock'
import { sha256, utf8Bytes } from './hashing'

// ---------------------------------------------------------------------------
// Proof of work
// ---------------------------------------------------------------------------

export interface PowChallenge {
  readonly challengeId: string
  readonly subject: string
  readonly difficultyBits: number
  /** Per-challenge CSPRNG salt (hex). */
  readonly salt: string
  readonly issuedAt: number
  readonly expiresAt: number
  readonly maxAttempts: number
}

export interface PowSolution {
  readonly challengeId: string
  readonly nonce: string
}

export type PowRejectReason =
  | 'unknown-challenge'
  | 'expired'
  | 'attempts-exhausted'
  | 'replayed-nonce'
  | 'insufficient-difficulty'

export interface PowVerification {
  readonly valid: boolean
  readonly reason?: PowRejectReason
  readonly difficultyBits: number
}

export interface PowIssueOptions {
  readonly subject: string
  /** Required leading zero bits, 1-32 (default 16). */
  readonly difficultyBits?: number
  /** Challenge lifetime (default 5 minutes). */
  readonly ttlMs?: number
  /** Verification attempts per challenge (default 64). */
  readonly maxAttempts?: number
}

const POW_DOMAIN = 'si:pow:v1\u0000'
const DEFAULT_POW_TTL_MS = 5 * 60_000
const DEFAULT_POW_DIFFICULTY = 16
const DEFAULT_POW_ATTEMPTS = 64
const MAX_POW_DIFFICULTY = 32
/** Ceiling on synchronous solver hashes (about a second of SHA-256). */
const MAX_SOLVE_HASHES = 2 ** 26

/** Leading zero bits of a digest, big-endian bit order. */
export function leadingZeroBits(digest: Uint8Array): number {
  let bits = 0
  for (const byte of digest) {
    if (byte === 0) {
      bits += 8
      continue
    }
    bits += Math.clz32(byte) - 24
    break
  }
  return bits
}

/**
 * Puzzle digest for one challenge/nonce pair. The preimage is
 * NUL-framed under a versioned domain tag, so a PoW digest can never be
 * confused with a MAC or content hash computed elsewhere.
 */
export function powDigest(challengeId: string, salt: string, nonce: string): Uint8Array {
  return sha256(utf8Bytes(`${POW_DOMAIN}${challengeId}\u0000${salt}\u0000${nonce}`))
}

/** Expected number of hashes to solve a difficulty (exponential scale). */
export function expectedHashes(difficultyBits: number): number {
  if (!Number.isSafeInteger(difficultyBits) || difficultyBits < 1) {
    throw new SelfImpulseError('INVALID_INPUT', 'expectedHashes: difficultyBits must be a positive integer', {
      details: { difficultyBits }
    })
  }
  if (difficultyBits > 52) return Number.POSITIVE_INFINITY
  return 2 ** difficultyBits
}

/** Smallest difficulty whose expected work is at least `targetHashes`. */
export function difficultyForTarget(targetHashes: number): number {
  if (!(targetHashes >= 1)) {
    throw new SelfImpulseError('INVALID_INPUT', 'difficultyForTarget: targetHashes must be >= 1', {
      details: { targetHashes }
    })
  }
  return Math.max(1, Math.min(MAX_POW_DIFFICULTY, Math.ceil(Math.log2(targetHashes))))
}

interface PowLedgerEntry {
  readonly challenge: PowChallenge
  attemptsUsed: number
  readonly usedNonces: Set<string>
}

export class PowService {
  readonly #ledger = new Map<string, PowLedgerEntry>()
  readonly #clock: Clock

  constructor(clock?: Clock) {
    this.#clock = resolveClock(clock)
  }

  /** Mint a fresh challenge bound to a subject. */
  issue(options: PowIssueOptions): PowChallenge {
    if (typeof options?.subject !== 'string' || options.subject.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'PowService.issue: subject is required')
    }
    const bits = options.difficultyBits ?? DEFAULT_POW_DIFFICULTY
    if (!Number.isSafeInteger(bits) || bits < 1 || bits > MAX_POW_DIFFICULTY) {
      throw new SelfImpulseError('INVALID_INPUT', `PowService.issue: difficultyBits must be an integer in [1,${MAX_POW_DIFFICULTY}]`, {
        details: { difficultyBits: options.difficultyBits }
      })
    }
    const ttl = options.ttlMs ?? DEFAULT_POW_TTL_MS
    if (!Number.isFinite(ttl) || ttl <= 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'PowService.issue: ttlMs must be positive')
    }
    const maxAttempts = options.maxAttempts ?? DEFAULT_POW_ATTEMPTS
    if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) {
      throw new SelfImpulseError('INVALID_INPUT', 'PowService.issue: maxAttempts must be a positive integer')
    }
    const now = this.#clock.now()
    const challenge: PowChallenge = {
      challengeId: randomBytes(12).toString('hex'),
      subject: options.subject,
      difficultyBits: bits,
      salt: randomBytes(16).toString('hex'),
      issuedAt: now,
      expiresAt: now + ttl,
      maxAttempts
    }
    this.#ledger.set(challenge.challengeId, { challenge, attemptsUsed: 0, usedNonces: new Set() })
    return challenge
  }

  /**
   * Client-side solver (tests and clients; the server never needs it).
   * Tries `budget` consecutive nonces starting at `startNonce` and returns the
   * first conforming one, or throws when the budget is exhausted. The default
   * budget is 256x the expected work, hard-capped so a high difficulty cannot
   * turn a synchronous call into an unbounded spin.
   */
  solve(
    challenge: PowChallenge,
    startNonce = 0,
    budget = Math.min(2 ** (challenge.difficultyBits + 8), MAX_SOLVE_HASHES)
  ): PowSolution {
    if (!Number.isSafeInteger(budget) || budget < 1) {
      throw new SelfImpulseError('INVALID_INPUT', 'PowService.solve: budget must be a positive integer', {
        details: { budget }
      })
    }
    for (let i = 0; i < budget; i++) {
      const nonce = String(startNonce + i)
      if (leadingZeroBits(powDigest(challenge.challengeId, challenge.salt, nonce)) >= challenge.difficultyBits) {
        return { challengeId: challenge.challengeId, nonce }
      }
    }
    throw new SelfImpulseError('POLICY_DENIED', 'PowService.solve: nonce budget exhausted', {
      details: { difficultyBits: challenge.difficultyBits, budget }
    })
  }

  /**
   * Check a solution against the ledger. Never throws for a bad solution:
   * every failure is a `{valid:false, reason}`. Successful nonces are burned.
   */
  verify(challengeId: string, nonce: string, at?: number): PowVerification {
    const entry = this.#ledger.get(challengeId)
    const now = at ?? this.#clock.now()
    if (entry === undefined) return { valid: false, reason: 'unknown-challenge', difficultyBits: 0 }
    const challenge = entry.challenge
    const base = { difficultyBits: challenge.difficultyBits }
    if (entry.attemptsUsed >= challenge.maxAttempts) return { valid: false, reason: 'attempts-exhausted', ...base }
    entry.attemptsUsed++
    if (now > challenge.expiresAt) return { valid: false, reason: 'expired', ...base }
    if (typeof nonce !== 'string' || nonce.length === 0 || nonce.length > 128) {
      return { valid: false, reason: 'insufficient-difficulty', ...base }
    }
    if (entry.usedNonces.has(nonce)) return { valid: false, reason: 'replayed-nonce', ...base }
    if (leadingZeroBits(powDigest(challenge.challengeId, challenge.salt, nonce)) < challenge.difficultyBits) {
      return { valid: false, reason: 'insufficient-difficulty', ...base }
    }
    entry.usedNonces.add(nonce)
    return { valid: true, ...base }
  }

  /** Throwing variant: expired maps to `CAPABILITY_EXPIRED`, the rest to `POLICY_DENIED`. */
  requireValid(challengeId: string, nonce: string, at?: number): void {
    const verdict = this.verify(challengeId, nonce, at)
    if (verdict.valid) return
    const code = verdict.reason === 'expired' ? 'CAPABILITY_EXPIRED' : 'POLICY_DENIED'
    throw new SelfImpulseError(code, `proof-of-work rejected: ${verdict.reason ?? 'invalid'}`, {
      details: { reason: verdict.reason, difficultyBits: verdict.difficultyBits }
    })
  }

  /** Drop expired challenges; returns removed count. */
  sweep(at?: number): number {
    const now = at ?? this.#clock.now()
    let removed = 0
    for (const [id, entry] of this.#ledger) {
      if (now > entry.challenge.expiresAt) {
        this.#ledger.delete(id)
        removed++
      }
    }
    return removed
  }

  trackedChallenges(): number {
    return this.#ledger.size
  }
}

// ---------------------------------------------------------------------------
// Tarpit
// ---------------------------------------------------------------------------

export interface TarpitOptions {
  readonly baseMs?: number
  readonly factor?: number
  readonly maxMs?: number
  /** Jitter band as a fraction of the raw delay, in [0,1) (default 0.2). */
  readonly jitterRatio?: number
  /** Idle time after which a subject's stage resets (default 60s). */
  readonly quietResetMs?: number
  readonly clock?: Clock
  /** Deterministic random source for tests (default Math.random). */
  readonly rand?: () => number
}

export interface TarpitStrike {
  readonly subject: string
  readonly stage: number
  /** Delay to wait before answering, jitter included. */
  readonly delayMs: number
  readonly at: number
}

interface TarpitSubject {
  stage: number
  lastStrike: number
}

export class Tarpit {
  readonly #subjects = new Map<string, TarpitSubject>()
  readonly #baseMs: number
  readonly #factor: number
  readonly #maxMs: number
  readonly #jitterRatio: number
  readonly #quietResetMs: number
  readonly #clock: Clock
  readonly #rand: () => number

  constructor(options: TarpitOptions = {}) {
    this.#baseMs = positive(options.baseMs ?? 250, 'baseMs')
    this.#jitterRatio = options.jitterRatio ?? 0.2
    if (!(this.#jitterRatio >= 0 && this.#jitterRatio < 1)) {
      throw new SelfImpulseError('INVALID_INPUT', 'Tarpit: jitterRatio must be in [0,1)', {
        details: { jitterRatio: options.jitterRatio }
      })
    }
    // The factor must clear the jitter band so stage i+1's minimum delay is
    // strictly above stage i's maximum: delays are monotone per subject.
    this.#factor = positive(options.factor ?? 2, 'factor')
    if (this.#factor < 1 + this.#jitterRatio) {
      throw new SelfImpulseError('INVALID_INPUT', 'Tarpit: factor must be >= 1 + jitterRatio to keep delays monotone', {
        details: { factor: this.#factor, jitterRatio: this.#jitterRatio }
      })
    }
    this.#maxMs = positive(options.maxMs ?? 10_000, 'maxMs')
    this.#quietResetMs = Math.max(0, options.quietResetMs ?? 60_000)
    this.#clock = resolveClock(options.clock)
    this.#rand = options.rand ?? Math.random
  }

  /** Record a strike and compute its staged delay (never sleeps). */
  strike(subject: string, at?: number): TarpitStrike {
    if (typeof subject !== 'string' || subject.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'Tarpit.strike: subject is required')
    }
    const now = at ?? this.#clock.now()
    let state = this.#subjects.get(subject)
    if (state === undefined || now - state.lastStrike > this.#quietResetMs) {
      state = { stage: 0, lastStrike: now }
      this.#subjects.set(subject, state)
    } else {
      state.stage++
      state.lastStrike = now
    }
    const raw = Math.min(this.#baseMs * this.#factor ** state.stage, this.#maxMs)
    const jitter = raw * this.#jitterRatio * clamp01(this.#rand())
    return { subject, stage: state.stage, delayMs: Math.max(1, Math.round(raw + jitter)), at: now }
  }

  /** Strike and actually wait on the injected clock before answering. */
  async punish(subject: string, at?: number): Promise<TarpitStrike> {
    const strikeResult = this.strike(subject, at)
    await this.#clock.sleep(strikeResult.delayMs)
    return strikeResult
  }

  /** Forget a subject (e.g. after it solved a challenge). */
  reset(subject: string): void {
    this.#subjects.delete(subject)
  }

  stageOf(subject: string): number {
    return this.#subjects.get(subject)?.stage ?? 0
  }

  tracked(): number {
    return this.#subjects.size
  }

  /** Pure delay formula for a stage, before jitter. */
  delayForStage(stage: number): number {
    if (!Number.isSafeInteger(stage) || stage < 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'Tarpit.delayForStage: stage must be a non-negative integer')
    }
    return Math.min(this.#baseMs * this.#factor ** stage, this.#maxMs)
  }
}

function positive(value: number, name: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new SelfImpulseError('INVALID_INPUT', `Tarpit: ${name} must be a positive finite number`, {
      details: { [name]: value }
    })
  }
  return value
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}
