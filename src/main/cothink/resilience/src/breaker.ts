/**
 * Circuit breakers: a per-dependency gate with three states and honest
 * reasons.
 *
 * - closed: traffic flows; consecutive failures count toward the trip.
 * - open: traffic is refused until the cooldown elapses.
 * - half-open: one probe at a time decides; enough successes close the
 *   breaker, one failure re-opens it.
 *
 * No clock is read here: the caller stamps `allow` and `record` with `at`,
 * and every transition states why it happened.
 */

import { assertTimestamp } from './clock.js'
import { ResilienceArgumentError } from './errors.js'

/** The three breaker states, from the reliability vocabulary. */
export const BreakerState = {
  Closed: 'closed',
  Open: 'open',
  HalfOpen: 'half-open'
} as const

export type BreakerStateValue = (typeof BreakerState)[keyof typeof BreakerState]

/** Tunables for one breaker. */
export interface BreakerPolicy {
  /** Consecutive failures that trip a closed breaker. */
  readonly failureThreshold: number
  /** Probe successes that close a half-open breaker. */
  readonly successThreshold: number
  /** How long an open breaker waits before allowing a probe. */
  readonly cooldownMs: number
  /** Probes allowed in flight at once while half-open. */
  readonly halfOpenMaxCalls: number
}

export type BreakerPolicyInput = Partial<BreakerPolicy>

/** Defaults tuned for an external dependency: five strikes, two probes, 30 s. */
export const DEFAULT_BREAKER_POLICY: BreakerPolicy = {
  failureThreshold: 5,
  successThreshold: 2,
  cooldownMs: 30_000,
  halfOpenMaxCalls: 1
}

/** Fill a partial policy with defaults and validate it. */
export function resolveBreakerPolicy(overrides: BreakerPolicyInput = {}): BreakerPolicy {
  const policy: BreakerPolicy = { ...DEFAULT_BREAKER_POLICY, ...overrides }
  if (!Number.isInteger(policy.failureThreshold) || policy.failureThreshold < 1) {
    throw new ResilienceArgumentError('failureThreshold must be an integer >= 1', {
      failureThreshold: policy.failureThreshold
    })
  }
  if (!Number.isInteger(policy.successThreshold) || policy.successThreshold < 1) {
    throw new ResilienceArgumentError('successThreshold must be an integer >= 1', {
      successThreshold: policy.successThreshold
    })
  }
  if (!Number.isFinite(policy.cooldownMs) || policy.cooldownMs < 0) {
    throw new ResilienceArgumentError('cooldownMs must be a finite number >= 0', { cooldownMs: policy.cooldownMs })
  }
  if (!Number.isInteger(policy.halfOpenMaxCalls) || policy.halfOpenMaxCalls < 1) {
    throw new ResilienceArgumentError('halfOpenMaxCalls must be an integer >= 1', {
      halfOpenMaxCalls: policy.halfOpenMaxCalls
    })
  }
  return policy
}

/** The gate's verdict for one call. */
export interface BreakerGate {
  readonly allowed: boolean
  readonly state: BreakerStateValue
  readonly reason: string
}

/** A breaker's state at one moment. */
export interface BreakerSnapshot {
  readonly breakerId: string
  readonly state: BreakerStateValue
  readonly consecutiveFailures: number
  readonly probesPassed: number
  readonly probesInFlight: number
  readonly trips: number
  readonly openedAt: number | null
  readonly lastTransitionAt: number | null
  readonly lastReason: string
  readonly at: number
}

/**
 * One circuit breaker.
 *
 * `allow(at)` reserves a half-open probe slot when it says yes, so every
 * allowed call must be settled with `record(ok, at)`.
 */
export class CircuitBreaker {
  readonly id: string

  private readonly policy: BreakerPolicy
  private current: BreakerStateValue = 'closed'
  private failures = 0
  private probesPassed = 0
  private probesInFlight = 0
  private trips = 0
  private openedAt: number | null = null
  private lastTransitionAt: number | null = null
  private lastReason = 'created closed; no failures recorded'

  constructor(id: string, policy: BreakerPolicyInput = {}) {
    if (!id.trim()) throw new ResilienceArgumentError('breaker id must be a non-empty string')
    this.id = id
    this.policy = resolveBreakerPolicy(policy)
  }

  /** The policy this breaker runs under. */
  policyOf(): BreakerPolicy {
    return this.policy
  }

  /** Current state without advancing the clock. */
  state(): BreakerStateValue {
    return this.current
  }

  /**
   * May a call pass right now? An open breaker flips to half-open once the
   * cooldown has elapsed; a half-open breaker hands out at most
   * `halfOpenMaxCalls` probes at a time.
   */
  allow(at: number): BreakerGate {
    assertTimestamp(at)
    if (this.current === 'open') {
      const openedAt = this.openedAt ?? 0
      const waited = at - openedAt
      if (waited < this.policy.cooldownMs) {
        const retryAfterMs = this.policy.cooldownMs - waited
        return {
          allowed: false,
          state: 'open',
          reason: `open for another ${retryAfterMs} ms (tripped at ${openedAt})`
        }
      }
      this.transition('half-open', at, `cooldown of ${this.policy.cooldownMs} ms elapsed since the trip at ${openedAt}`)
    }
    if (this.current === 'half-open') {
      if (this.probesInFlight >= this.policy.halfOpenMaxCalls) {
        return {
          allowed: false,
          state: 'half-open',
          reason: `${this.probesInFlight} probe(s) in flight; waiting for an outcome`
        }
      }
      this.probesInFlight++
      return {
        allowed: true,
        state: 'half-open',
        reason: `probe allowed (${this.probesPassed} of ${this.policy.successThreshold} successes so far)`
      }
    }
    return {
      allowed: true,
      state: 'closed',
      reason: `closed; ${this.failures} of ${this.policy.failureThreshold} consecutive failures`
    }
  }

  /** Record one call outcome and return the state it produced. */
  record(ok: boolean, at: number): BreakerSnapshot {
    assertTimestamp(at)
    if (this.current === 'half-open') {
      this.probesInFlight = Math.max(0, this.probesInFlight - 1)
      if (ok) {
        this.probesPassed++
        if (this.probesPassed >= this.policy.successThreshold) {
          this.failures = 0
          this.probesPassed = 0
          this.openedAt = null
          this.transition('closed', at, `${this.policy.successThreshold} probe(s) succeeded; closing`)
        } else {
          this.lastReason = `probe succeeded (${this.probesPassed} of ${this.policy.successThreshold}); still half-open`
        }
      } else {
        this.failures++
        this.probesPassed = 0
        this.openedAt = at
        this.trips++
        this.transition('open', at, 'probe failed while half-open; re-opening')
      }
      return this.snapshot(at)
    }
    if (this.current === 'open') {
      if (!ok) this.failures++
      this.lastReason = ok
        ? 'outcome recorded while open; the breaker recovers only through a probe'
        : 'failure recorded while open; the breaker recovers only through a probe'
      return this.snapshot(at)
    }
    if (ok) {
      this.failures = 0
      this.lastReason = 'success in closed state; failure count reset'
    } else {
      this.failures++
      if (this.failures >= this.policy.failureThreshold) {
        this.openedAt = at
        this.trips++
        this.transition(
          'open',
          at,
          `${this.failures} consecutive failures reached the trip threshold of ${this.policy.failureThreshold}`
        )
      } else {
        this.lastReason = `failure ${this.failures} of ${this.policy.failureThreshold}; still closed`
      }
    }
    return this.snapshot(at)
  }

  /** Operator reset: close the breaker and say why. */
  reset(at: number, reason: string): BreakerSnapshot {
    assertTimestamp(at)
    if (!reason.trim()) throw new ResilienceArgumentError('a breaker reset needs a reason')
    this.failures = 0
    this.probesPassed = 0
    this.probesInFlight = 0
    this.openedAt = null
    this.transition('closed', at, `operator reset: ${reason}`)
    return this.snapshot(at)
  }

  /** The breaker's full state at `at`. */
  snapshot(at: number): BreakerSnapshot {
    assertTimestamp(at)
    return {
      breakerId: this.id,
      state: this.current,
      consecutiveFailures: this.failures,
      probesPassed: this.probesPassed,
      probesInFlight: this.probesInFlight,
      trips: this.trips,
      openedAt: this.openedAt,
      lastTransitionAt: this.lastTransitionAt,
      lastReason: this.lastReason,
      at
    }
  }

  /** Lifetime counters, matching the reliability notes' breaker stats. */
  stats(): { trips: number; state: BreakerStateValue; consecutiveFailures: number } {
    return { trips: this.trips, state: this.current, consecutiveFailures: this.failures }
  }

  private transition(to: BreakerStateValue, at: number, reason: string): void {
    this.current = to
    this.lastTransitionAt = at
    this.lastReason = reason
  }
}

/** Roll a set of breaker states into one wall line. */
export function breakerRollup(states: readonly BreakerStateValue[]): {
  closed: number
  open: number
  halfOpen: number
  anyOpen: boolean
} {
  const closed = states.filter((state) => state === 'closed').length
  const open = states.filter((state) => state === 'open').length
  const halfOpen = states.filter((state) => state === 'half-open').length
  return { closed, open, halfOpen, anyOpen: open + halfOpen > 0 }
}

/** A named collection of breakers, one per guarded dependency. */
export class BreakerWall {
  private readonly breakers = new Map<string, CircuitBreaker>()

  /** Add a breaker; ids are unique. */
  add(breaker: CircuitBreaker): void {
    if (this.breakers.has(breaker.id)) {
      throw new ResilienceArgumentError(`breaker "${breaker.id}" is already on the wall`, { breakerId: breaker.id })
    }
    this.breakers.set(breaker.id, breaker)
  }

  /** Create-and-add in one step. */
  create(id: string, policy: BreakerPolicyInput = {}): CircuitBreaker {
    const breaker = new CircuitBreaker(id, policy)
    this.add(breaker)
    return breaker
  }

  get(id: string): CircuitBreaker | undefined {
    return this.breakers.get(id)
  }

  ids(): readonly string[] {
    return [...this.breakers.keys()]
  }

  states(): readonly BreakerStateValue[] {
    return [...this.breakers.values()].map((breaker) => breaker.state())
  }

  /** The wall's state distribution. */
  rollup(): { closed: number; open: number; halfOpen: number; anyOpen: boolean } {
    return breakerRollup(this.states())
  }

  /** Ids of every breaker not currently closed. */
  openIds(): readonly string[] {
    return [...this.breakers.values()].filter((breaker) => breaker.state() !== 'closed').map((breaker) => breaker.id)
  }
}
