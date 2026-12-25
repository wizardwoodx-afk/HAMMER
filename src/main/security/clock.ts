/**
 * SelfImpulse — injectable time source for the security primitives.
 *
 * Rate limiters, tarpits, proof-of-work ledgers, lockdown ladders and anomaly
 * baselines all need "now", and none of them may reach for `Date.now()`
 * directly: a limiter you cannot move through time is a limiter you cannot
 * test. Every such module takes a {@link Clock}; {@link SystemClock} is the
 * production default and {@link ManualClock} is the deterministic test clock.
 */

import { SelfImpulseError } from '@shared/contracts'

/** The two capabilities security code needs from time. */
export interface Clock {
  /** Wall clock in integer milliseconds. */
  now(): number
  /** Resolve after `ms` milliseconds (immediately for non-positive values). */
  sleep(ms: number): Promise<void>
}

/** Production clock backed by `Date.now` and real timers. */
export class SystemClock implements Clock {
  now(): number {
    return Date.now()
  }

  sleep(ms: number): Promise<void> {
    if (!Number.isFinite(ms) || ms <= 0) return Promise.resolve()
    return new Promise((resolve) => setTimeout(resolve, ms))
  }
}

/** Shared production clock instance (stateless, safe to reuse). */
export const systemClock: Clock = new SystemClock()

interface Sleeper {
  readonly until: number
  readonly resolve: () => void
}

/**
 * Deterministic clock for tests. Time only moves when the test moves it:
 * {@link ManualClock.set} / {@link ManualClock.advance} release every pending
 * sleep whose deadline has passed, in deadline order, so an `awaitTake` loop
 * makes progress one microtask drain at a time.
 */
export class ManualClock implements Clock {
  #time: number
  #sleepers: Sleeper[] = []

  constructor(startAt = 0) {
    if (!Number.isFinite(startAt)) {
      throw new SelfImpulseError('INVALID_INPUT', 'ManualClock: startAt must be a finite number')
    }
    this.#time = startAt
  }

  now(): number {
    return this.#time
  }

  sleep(ms: number): Promise<void> {
    if (!Number.isFinite(ms) || ms <= 0) return Promise.resolve()
    return new Promise<void>((resolve) => {
      this.#sleepers.push({ until: this.#time + ms, resolve })
    })
  }

  /** Jump to an absolute time. Refuses to move backwards. */
  set(t: number): void {
    if (!Number.isSafeInteger(t) || t < this.#time) {
      throw new SelfImpulseError('INVALID_INPUT', 'ManualClock: cannot move backwards', {
        details: { from: this.#time, to: t }
      })
    }
    this.#time = t
    const due: Sleeper[] = []
    const waiting: Sleeper[] = []
    for (const sleeper of this.#sleepers) {
      if (sleeper.until <= t) due.push(sleeper)
      else waiting.push(sleeper)
    }
    this.#sleepers = waiting.sort((a, b) => a.until - b.until)
    for (const sleeper of due) sleeper.resolve()
  }

  /** Advance by a relative amount (rounded, never negative). */
  advance(ms: number): void {
    this.set(this.#time + Math.max(0, Math.round(ms)))
  }

  /** Number of sleeps still waiting on a clock advance. */
  pendingSleeps(): number {
    return this.#sleepers.length
  }
}

/** Use the caller's clock when provided, else the shared system clock. */
export function resolveClock(clock?: Clock): Clock {
  return clock ?? systemClock
}
