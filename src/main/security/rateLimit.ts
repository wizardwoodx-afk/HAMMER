/**
 * SelfImpulse — rate-limiting primitives (main process).
 *
 * Four deterministic algorithms behind one {@link RateLimiter} interface, all
 * driven by an injectable {@link Clock} so every refill, retry-after and
 * decay math is reproducible in tests:
 *
 * - {@link TokenBucket} — sustained refill with a bounded burst capacity.
 * - {@link GcraLimiter} — the Generic Cell Rate Algorithm: a single virtual
 *   "theoretical arrival time" scalar per limiter, which is the cheapest
 *   correct way to enforce an average rate with burst tolerance.
 * - {@link SlidingWindowLimiter} — a weighted trailing-window counter: no
 *   fixed-window edge burst, with millisecond-precise retry-after.
 * - {@link AdaptiveLimiter} — wraps any limiter and tightens it while a
 *   subject keeps violating, relaxing back as behaviour normalizes.
 *
 * {@link KeyedRateLimiter} holds one limiter per namespaced subject
 * (`ip:…`, `user:…`, `run:…`) with idle TTL sweeping so a flood of unique
 * subjects cannot grow memory without bound.
 *
 * Subjects are namespaced strings, never bare ids: a shared NAT address and
 * one signed-in person are different budgets, and the key makes that split
 * explicit at the call site.
 */

import { SelfImpulseError } from '@shared/contracts'
import { resolveClock, type Clock } from './clock'

/** Which algorithm produced a result. */
export type RateLimitKind = 'token-bucket' | 'gcra' | 'sliding-window' | 'adaptive'

/** Outcome of one non-blocking attempt. */
export interface RateLimitResult {
  readonly allowed: boolean
  /** Milliseconds until a retry could conform (0 when allowed). */
  readonly retryAfterMs: number
  /** Whole units of allowance left after this attempt (approximate for weighted algorithms). */
  readonly remaining: number
  /** Configured limit in the algorithm's own units (tokens, cells, weighted cost). */
  readonly limit: number
  readonly kind: RateLimitKind
}

/** The common surface every limiter implements. */
export interface RateLimiter {
  readonly kind: RateLimitKind
  /**
   * Attempt to consume `cost` units. Never blocks and never throws for a
   * plain denial — the result says whether the attempt was allowed.
   */
  tryTake(cost?: number, now?: number): RateLimitResult
}

/** Subject families for keyed limiters. */
export type SubjectKind = 'ip' | 'user' | 'agent-run' | 'session' | 'custom'

/** Namespace an id so per-IP / per-user / per-run budgets stay independent. */
export function subjectKey(kind: SubjectKind, id: string): string {
  if (typeof id !== 'string' || id.length === 0) {
    throw invalid('subjectKey: id must be a non-empty string')
  }
  if (id.includes('\u0000')) {
    throw invalid('subjectKey: id must not contain NUL', { id })
  }
  return `${kind}:${id}`
}

/** Typed rejection carrying the retry hint and policy in `details`. */
export function rateLimitedError(
  subject: string,
  result: RateLimitResult,
  extra?: Record<string, unknown>
): SelfImpulseError {
  return new SelfImpulseError('RATE_LIMITED', `rate limit exceeded for ${subject}`, {
    details: {
      subject,
      policy: result.kind,
      retryAfterMs: result.retryAfterMs,
      limit: result.limit,
      ...extra
    }
  })
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

function invalid(message: string, details?: Record<string, unknown>): SelfImpulseError {
  return new SelfImpulseError('INVALID_INPUT', message, details === undefined ? {} : { details })
}

function positive(value: number, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw invalid(`${name} must be a positive finite number`, { name, value })
  }
  return value
}

function nonNegative(value: number, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw invalid(`${name} must be a non-negative finite number`, { name, value })
  }
  return value
}

function unitInterval(value: number, name: string): number {
  if (!(value > 0 && value <= 1)) {
    throw invalid(`${name} must be in (0, 1]`, { name, value })
  }
  return value
}

// ---------------------------------------------------------------------------
// Token bucket
// ---------------------------------------------------------------------------

export interface TokenBucketOptions {
  /** Sustained refill rate in tokens per second (> 0). */
  readonly ratePerSec: number
  /** Maximum burst tokens held (bucket capacity, > 0). */
  readonly capacity: number
  readonly clock?: Clock
}

/**
 * Classic token bucket. `tokens(t) = min(capacity, tokens(t0) + (t-t0)·rate)`.
 * A take of `cost` succeeds when at least `cost` tokens are available.
 */
export class TokenBucket implements RateLimiter {
  readonly kind: RateLimitKind = 'token-bucket'
  readonly #ratePerMs: number
  readonly #capacity: number
  readonly #clock: Clock
  #tokens: number
  #lastRefillMs: number

  constructor(options: TokenBucketOptions) {
    const rate = positive(options.ratePerSec, 'ratePerSec')
    this.#capacity = positive(options.capacity, 'capacity')
    this.#ratePerMs = rate / 1000
    this.#clock = resolveClock(options.clock)
    this.#tokens = this.#capacity
    this.#lastRefillMs = this.#clock.now()
  }

  get capacity(): number {
    return this.#capacity
  }

  /** Tokens available at `now` (after refill), without consuming any. */
  available(now?: number): number {
    const at = now ?? this.#clock.now()
    const elapsed = at - this.#lastRefillMs
    if (elapsed <= 0) return this.#tokens
    return Math.min(this.#capacity, this.#tokens + elapsed * this.#ratePerMs)
  }

  tryTake(cost = 1, now?: number): RateLimitResult {
    const c = nonNegative(cost, 'cost')
    const at = now ?? this.#clock.now()
    const available = this.available(at)
    if (available >= c) {
      this.#tokens = available - c
      if (at > this.#lastRefillMs) this.#lastRefillMs = at
      return { allowed: true, retryAfterMs: 0, remaining: Math.floor(this.#tokens), limit: this.#capacity, kind: this.kind }
    }
    // A denial still advances the refill anchor: the elapsed time was
    // accounted for above and must not be counted twice on the next take.
    if (at > this.#lastRefillMs) {
      this.#tokens = available
      this.#lastRefillMs = at
    }
    const deficit = c - available
    return {
      allowed: false,
      retryAfterMs: Math.max(1, Math.ceil(deficit / this.#ratePerMs)),
      remaining: Math.floor(available),
      limit: this.#capacity,
      kind: this.kind
    }
  }

  /** Block until `cost` is affordable on the injected clock; false on timeout. */
  async awaitTake(cost = 1, timeoutMs?: number): Promise<boolean> {
    const deadline = timeoutMs === undefined ? undefined : this.#clock.now() + timeoutMs
    for (;;) {
      const result = this.tryTake(cost)
      if (result.allowed) return true
      if (deadline !== undefined) {
        const left = deadline - this.#clock.now()
        if (left <= 0) return false
        await this.#clock.sleep(Math.min(result.retryAfterMs, left))
      } else {
        await this.#clock.sleep(result.retryAfterMs)
      }
    }
  }
}

// ---------------------------------------------------------------------------
// GCRA
// ---------------------------------------------------------------------------

export interface GcraOptions {
  /** Sustainable rate in cells per second (> 0). */
  readonly ratePerSec: number
  /** Maximum back-to-back cells after an idle period (>= 1). */
  readonly burstCells: number
  readonly clock?: Clock
}

export interface GcraResult extends RateLimitResult {
  /** Theoretical arrival time of the next conforming cell (virtual ms). */
  readonly tat: number
  readonly conformant: boolean
}

/**
 * Generic Cell Rate Algorithm.
 *
 * Each limiter keeps one scalar, the theoretical arrival time (TAT) of the
 * next conforming cell. For a cell arriving at real time `t` with emission
 * interval `T = 1000/ratePerSec` and burst tolerance `τ = (burst-1)·T`:
 *
 * - virtual debt `X = TAT - t`; `X > τ` means non-conformant;
 * - a conformant cell schedules `TAT' = max(t, TAT) + cost·T`.
 *
 * After an idle period `burstCells` cells fit back to back, and the
 * long-run admitted rate is exactly `ratePerSec`.
 */
export class GcraLimiter implements RateLimiter {
  readonly kind: RateLimitKind = 'gcra'
  readonly #intervalMs: number
  readonly #burstToleranceMs: number
  readonly #clock: Clock
  #tat: number

  constructor(options: GcraOptions) {
    const rate = positive(options.ratePerSec, 'ratePerSec')
    const burst = Math.max(1, Math.floor(positive(options.burstCells, 'burstCells')))
    this.#clock = resolveClock(options.clock)
    this.#intervalMs = 1000 / rate
    this.#burstToleranceMs = (burst - 1) * this.#intervalMs
    this.#tat = this.#clock.now()
  }

  /** Burst size in whole cells, as configured (for reporting). */
  get burstCells(): number {
    return Math.round(this.#burstToleranceMs / this.#intervalMs) + 1
  }

  get currentTat(): number {
    return this.#tat
  }

  tryTake(cost = 1, now?: number): GcraResult {
    const c = nonNegative(cost, 'cost')
    if (c === 0) return this.peek(now)
    const t = now ?? this.#clock.now()
    const debt = this.#tat - t
    const tolerance = this.#burstToleranceMs
    const limit = this.burstCells
    if (debt > tolerance) {
      return {
        allowed: false,
        conformant: false,
        tat: this.#tat,
        retryAfterMs: Math.max(1, Math.ceil(this.#tat - tolerance - t)),
        remaining: 0,
        limit,
        kind: this.kind
      }
    }
    this.#tat = Math.max(t, this.#tat) + c * this.#intervalMs
    return {
      allowed: true,
      conformant: true,
      tat: this.#tat,
      retryAfterMs: 0,
      remaining: this.#remainingAt(this.#tat, t),
      limit,
      kind: this.kind
    }
  }

  /** Conformance check that schedules nothing. */
  peek(now?: number): GcraResult {
    const t = now ?? this.#clock.now()
    const debt = this.#tat - t
    const tolerance = this.#burstToleranceMs
    const limit = this.burstCells
    if (debt > tolerance) {
      return {
        allowed: false,
        conformant: false,
        tat: this.#tat,
        retryAfterMs: Math.max(1, Math.ceil(this.#tat - tolerance - t)),
        remaining: 0,
        limit,
        kind: this.kind
      }
    }
    return {
      allowed: true,
      conformant: true,
      tat: this.#tat,
      retryAfterMs: 0,
      remaining: this.#remainingAt(this.#tat, t),
      limit,
      kind: this.kind
    }
  }

  /** Blocking take; waits out non-conformance on the injected clock. */
  async awaitTake(cost = 1, timeoutMs?: number): Promise<boolean> {
    const deadline = timeoutMs === undefined ? undefined : this.#clock.now() + timeoutMs
    for (;;) {
      const result = this.tryTake(cost)
      if (result.allowed) return true
      if (deadline !== undefined) {
        const left = deadline - this.#clock.now()
        if (left <= 0) return false
        await this.#clock.sleep(Math.min(result.retryAfterMs, left))
      } else {
        await this.#clock.sleep(result.retryAfterMs)
      }
    }
  }

  /** Whole unit cells still admissible at `t` given the current TAT. */
  #remainingAt(tat: number, t: number): number {
    const debt = tat - t
    if (debt > this.#burstToleranceMs) return 0
    return Math.floor((this.#burstToleranceMs - debt) / this.#intervalMs) + 1
  }
}

// ---------------------------------------------------------------------------
// Weighted sliding window
// ---------------------------------------------------------------------------

interface WindowSlot {
  /** Aligned bucket start (ms). */
  readonly start: number
  /** Accumulated weighted cost in this bucket. */
  count: number
}

export interface SlidingWindowOptions {
  /** Maximum weighted cost inside any trailing window (> 0). */
  readonly limit: number
  /** Trailing window length in milliseconds (> 0). */
  readonly windowMs: number
  /** Buckets the window is divided into (>= 1, default 8). */
  readonly slots?: number
  readonly clock?: Clock
}

/**
 * Weighted sliding-window counter.
 *
 * The live window `[t-windowMs, t)` is divided into aligned slots of
 * `slotMs`. A slot containing `t` is entirely inside the window, so it counts
 * at full weight; older slots count proportionally to the fraction of their
 * span still overlapping the window. That makes the effective count
 * continuous (no 2x burst at fixed-window edges) and monotone non-increasing
 * in `t`, which is what lets retry-after be found by binary search.
 */
export class SlidingWindowLimiter implements RateLimiter {
  readonly kind: RateLimitKind = 'sliding-window'
  readonly #limit: number
  readonly #windowMs: number
  readonly #slotMs: number
  readonly #clock: Clock
  readonly #slots: WindowSlot[] = []
  #lastSeen: number

  constructor(options: SlidingWindowOptions) {
    this.#limit = positive(options.limit, 'limit')
    this.#windowMs = Math.max(1, Math.floor(positive(options.windowMs, 'windowMs')))
    const slots = Math.max(1, Math.floor(options.slots ?? 8))
    this.#slotMs = Math.max(1, Math.floor(this.#windowMs / slots))
    this.#clock = resolveClock(options.clock)
    this.#lastSeen = this.#clock.now()
  }

  /** Weighted cost inside the trailing window at `now` (pure). */
  effectiveAt(now: number): number {
    const windowStart = now - this.#windowMs
    let total = 0
    for (const slot of this.#slots) {
      const slotEnd = slot.start + this.#slotMs
      if (slot.start <= now && now < slotEnd) {
        total += slot.count
        continue
      }
      const overlap = Math.min(slotEnd, now) - Math.max(slot.start, windowStart)
      if (overlap > 0) total += slot.count * (overlap / this.#slotMs)
    }
    return total
  }

  tryTake(cost = 1, now?: number): RateLimitResult {
    const c = nonNegative(cost, 'cost')
    const at = Math.max(now ?? this.#clock.now(), this.#lastSeen)
    this.#lastSeen = at
    this.#prune(at)
    const effective = this.effectiveAt(at)
    if (effective + c <= this.#limit + 1e-9) {
      // A zero-cost probe observes without mutating (no empty slot created).
      if (c > 0) this.#slotFor(at).count += c
      const after = this.effectiveAt(at)
      return {
        allowed: true,
        retryAfterMs: 0,
        remaining: Math.max(0, Math.floor(this.#limit - after)),
        limit: this.#limit,
        kind: this.kind
      }
    }
    // Denied: the earliest `t` where the decaying window would admit `c`.
    const horizon = this.#windowMs + this.#slotMs
    const fits = (t: number): boolean => this.effectiveAt(t) + c <= this.#limit + 1e-9
    if (!fits(at + horizon)) {
      return {
        allowed: false,
        retryAfterMs: Math.max(1, horizon),
        remaining: Math.max(0, Math.floor(this.#limit - effective)),
        limit: this.#limit,
        kind: this.kind
      }
    }
    let lo = 1
    let hi = horizon
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2)
      if (fits(at + mid)) hi = mid
      else lo = mid + 1
    }
    return {
      allowed: false,
      retryAfterMs: Math.max(1, lo),
      remaining: Math.max(0, Math.floor(this.#limit - effective)),
      limit: this.#limit,
      kind: this.kind
    }
  }

  /** Drop slots that no longer overlap the live window. */
  #prune(now: number): void {
    const cutoff = now - this.#windowMs
    let firstLive = 0
    while (firstLive < this.#slots.length && this.#slots[firstLive]!.start + this.#slotMs <= cutoff) {
      firstLive++
    }
    if (firstLive > 0) this.#slots.splice(0, firstLive)
  }

  #slotFor(now: number): WindowSlot {
    const start = now - (((now % this.#slotMs) + this.#slotMs) % this.#slotMs)
    const last = this.#slots[this.#slots.length - 1]
    if (last !== undefined && last.start === start) return last
    const slot: WindowSlot = { start, count: 0 }
    this.#slots.push(slot)
    return slot
  }
}

// ---------------------------------------------------------------------------
// Adaptive wrapper
// ---------------------------------------------------------------------------

export interface AdaptiveOptions {
  /** Underlying limiter whose effective allowance is scaled. */
  readonly base: RateLimiter
  /** EWMA smoothing factor in (0,1] (default 0.4; 1 = no memory). */
  readonly ewmaAlpha?: number
  /** Tightening per violating take, scaled by the EWMA (default 0.2). */
  readonly tightenStep?: number
  /** Relaxation per clean take, scaled by `1 - EWMA` (default 0.05). */
  readonly relaxStep?: number
  /** Floor of the tightening factor in (0,1] (default 0.1). */
  readonly minFactor?: number
  readonly clock?: Clock
}

export interface AdaptiveStats {
  readonly factor: number
  readonly violationEwma: number
  readonly violations: number
  readonly successes: number
}

/**
 * Adaptive limiter: an EWMA of violations modulates a factor in
 * `[minFactor, 1]`, and each request's cost is divided by that factor before
 * hitting the base limiter. Repeated abuse tightens geometrically; a quiet
 * run relaxes back to the base policy. The reported `limit`/`remaining` are
 * the scaled values the caller actually experienced.
 */
export class AdaptiveLimiter implements RateLimiter {
  readonly kind: RateLimitKind = 'adaptive'
  readonly #base: RateLimiter
  readonly #alpha: number
  readonly #tightenStep: number
  readonly #relaxStep: number
  readonly #minFactor: number
  #factor = 1
  #ewma = 0
  #violations = 0
  #successes = 0

  constructor(options: AdaptiveOptions) {
    if (options?.base === undefined || options.base === null) {
      throw invalid('AdaptiveLimiter: base limiter is required')
    }
    this.#base = options.base
    this.#alpha = unitInterval(options.ewmaAlpha ?? 0.4, 'ewmaAlpha')
    this.#tightenStep = unitInterval(options.tightenStep ?? 0.2, 'tightenStep')
    this.#relaxStep = unitInterval(options.relaxStep ?? 0.05, 'relaxStep')
    this.#minFactor = unitInterval(options.minFactor ?? 0.1, 'minFactor')
  }

  get currentFactor(): number {
    return this.#factor
  }

  stats(): AdaptiveStats {
    return {
      factor: this.#factor,
      violationEwma: this.#ewma,
      violations: this.#violations,
      successes: this.#successes
    }
  }

  tryTake(cost = 1, now?: number): RateLimitResult {
    const c = nonNegative(cost, 'cost')
    const factorBefore = this.#factor
    // Tightening is expressed as charging more cost for the same request;
    // a zero-cost probe always passes through unscaled.
    const scaled = c === 0 ? 0 : c / factorBefore
    const result = this.#base.tryTake(scaled, now)
    // Probes are not behavior: a cost-0 check must not relax the factor.
    if (c > 0) this.#observe(result.allowed)
    return {
      ...result,
      kind: this.kind,
      limit: result.limit * factorBefore,
      remaining: Math.max(0, Math.floor(result.remaining * factorBefore))
    }
  }

  /** Operator override / test seam. Clamped to `[minFactor, 1]`. */
  setFactor(factor: number): void {
    if (typeof factor !== 'number' || !Number.isFinite(factor)) {
      throw invalid('AdaptiveLimiter.setFactor: factor must be finite', { factor })
    }
    this.#factor = Math.min(1, Math.max(this.#minFactor, factor))
  }

  #observe(allowed: boolean): void {
    const violation = allowed ? 0 : 1
    this.#ewma = this.#alpha * violation + (1 - this.#alpha) * this.#ewma
    if (allowed) {
      this.#successes++
      if (this.#factor < 1) this.#factor = Math.min(1, this.#factor + this.#relaxStep * (1 - this.#ewma))
    } else {
      this.#violations++
      this.#factor = Math.max(this.#minFactor, this.#factor - this.#tightenStep * this.#ewma)
    }
  }
}

// ---------------------------------------------------------------------------
// Keyed per-subject map
// ---------------------------------------------------------------------------

export type LimiterSpec =
  | { readonly kind: 'token-bucket'; readonly ratePerSec: number; readonly capacity: number }
  | { readonly kind: 'gcra'; readonly ratePerSec: number; readonly burstCells: number }
  | { readonly kind: 'sliding-window'; readonly limit: number; readonly windowMs: number; readonly slots?: number }
  | {
      readonly kind: 'adaptive'
      readonly base: LimiterSpec
      readonly ewmaAlpha?: number
      readonly tightenStep?: number
      readonly relaxStep?: number
      readonly minFactor?: number
    }

export interface KeyedRateLimiterOptions {
  readonly spec: LimiterSpec
  /** Idle time after which a subject's limiter is discarded (> 0). */
  readonly ttlMs: number
  /** Soft cap on tracked subjects; a sweep runs when crossed (default 4096). */
  readonly maxSubjects?: number
  readonly clock?: Clock
}

interface SubjectEntry {
  readonly limiter: RateLimiter
  lastUsed: number
}

/**
 * One limiter per subject, created on first sight and swept after an idle
 * TTL. `takeOrThrow` raises the typed `RATE_LIMITED` error with the retry
 * hint in `details`; the plain `take` returns the result so callers can
 * decide their own response.
 */
export class KeyedRateLimiter {
  readonly #entries = new Map<string, SubjectEntry>()
  readonly #spec: LimiterSpec
  readonly #ttlMs: number
  readonly #maxSubjects: number
  readonly #clock: Clock

  constructor(options: KeyedRateLimiterOptions) {
    if (options?.spec === undefined || options.spec === null) {
      throw invalid('KeyedRateLimiter: spec is required')
    }
    this.#ttlMs = positive(options.ttlMs, 'ttlMs')
    this.#maxSubjects = Math.max(1, Math.floor(options.maxSubjects ?? 4096))
    this.#clock = resolveClock(options.clock)
    this.#spec = options.spec
    // Validate eagerly: an invalid spec must fail at construction, not on
    // the first subject's first take.
    this.#build()
  }

  size(): number {
    return this.#entries.size
  }

  subjects(): Array<{ subject: string; lastUsed: number }> {
    return [...this.#entries].map(([subject, entry]) => ({ subject, lastUsed: entry.lastUsed }))
  }

  take(subject: string, cost = 1, now?: number): RateLimitResult {
    if (typeof subject !== 'string' || subject.length === 0) {
      throw invalid('KeyedRateLimiter.take: subject must be a non-empty string')
    }
    const at = now ?? this.#clock.now()
    const entry = this.#entryFor(subject, at)
    const result = entry.limiter.tryTake(cost, at)
    entry.lastUsed = at
    if (this.#entries.size > this.#maxSubjects) this.sweep(at)
    return result
  }

  /** Observe without spending budget (cost-0 probe). */
  peek(subject: string, now?: number): RateLimitResult {
    const at = now ?? this.#clock.now()
    const entry = this.#entries.get(subject)
    if (entry === undefined || at - entry.lastUsed > this.#ttlMs) return this.#build().tryTake(0, at)
    return entry.limiter.tryTake(0, at)
  }

  /** Take or throw the typed `RATE_LIMITED` error. */
  takeOrThrow(subject: string, cost = 1, now?: number): void {
    const result = this.take(subject, cost, now)
    if (!result.allowed) throw rateLimitedError(subject, result)
  }

  /** Drop subjects idle past the TTL; returns how many were removed. */
  sweep(now?: number): number {
    const at = now ?? this.#clock.now()
    let removed = 0
    for (const [subject, entry] of this.#entries) {
      if (at - entry.lastUsed > this.#ttlMs) {
        this.#entries.delete(subject)
        removed++
      }
    }
    return removed
  }

  #entryFor(subject: string, now: number): SubjectEntry {
    const existing = this.#entries.get(subject)
    if (existing !== undefined && now - existing.lastUsed <= this.#ttlMs) return existing
    const entry: SubjectEntry = { limiter: this.#build(), lastUsed: now }
    this.#entries.set(subject, entry)
    return entry
  }

  #build(): RateLimiter {
    return buildFromSpec(this.#spec, this.#clock)
  }
}

function buildFromSpec(spec: LimiterSpec, clock: Clock): RateLimiter {
  switch (spec.kind) {
    case 'token-bucket':
      return new TokenBucket({ ratePerSec: spec.ratePerSec, capacity: spec.capacity, clock })
    case 'gcra':
      return new GcraLimiter({ ratePerSec: spec.ratePerSec, burstCells: spec.burstCells, clock })
    case 'sliding-window':
      return new SlidingWindowLimiter({
        limit: spec.limit,
        windowMs: spec.windowMs,
        ...(spec.slots === undefined ? {} : { slots: spec.slots }),
        clock
      })
    case 'adaptive':
      return new AdaptiveLimiter({
        base: buildFromSpec(spec.base, clock),
        ...(spec.ewmaAlpha === undefined ? {} : { ewmaAlpha: spec.ewmaAlpha }),
        ...(spec.tightenStep === undefined ? {} : { tightenStep: spec.tightenStep }),
        ...(spec.relaxStep === undefined ? {} : { relaxStep: spec.relaxStep }),
        ...(spec.minFactor === undefined ? {} : { minFactor: spec.minFactor }),
        clock
      })
    default:
      // A spec that crossed an untyped boundary with an unknown kind is
      // refused, never silently treated as unlimited.
      throw invalid('unknown limiter spec kind', { kind: (spec as { kind?: unknown }).kind })
  }
}
