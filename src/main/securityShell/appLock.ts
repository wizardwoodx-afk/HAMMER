/**
 * SelfImpulse — application lock controller.
 *
 * Owns the one piece of state every secret-holding surface has to agree on:
 * *is the shell locked right now?* It flips to locked on an idle timeout, on
 * OS suspend and (optionally) when the window is hidden, and it never unlocks
 * on its own — only an explicit `markUnlocked()` after a successful unlock.
 *
 * Design rules, each one learned from a way auto-lock goes wrong:
 *
 * - **Lock is synchronous in state, asynchronous in wipe.** The moment a lock
 *   is requested the controller reports `isLocked === true`; the injected
 *   `doLock` (which drops keys and closes stores) runs afterwards. A caller
 *   can never observe "unlocked" while the wipe is still pending.
 * - **One wipe at a time.** A second lock request while a wipe is in flight
 *   joins the same promise instead of running `doLock` twice.
 * - **Listeners fire once per lock, after the wipe settles**, with whether the
 *   wipe succeeded. A failing wipe does not flip the state back.
 * - **Time and timers are injected.** `Clock` comes from `@main/security` and
 *   the interval host can be swapped, so idle arithmetic and timer behaviour
 *   are deterministic in tests.
 * - **The interval is unref'd when the host allows it**, so the watchdog never
 *   keeps a quitting process alive.
 */

import { resolveClock, type Clock } from '../security/clock'
import { SecurityShellError } from './errors'

/** Why the shell locked. `startup` is the initial state, not an event. */
export const LOCK_REASONS = [
  'startup',
  'user',
  'idle-timeout',
  'window-hidden',
  'system-sleep',
  'policy'
] as const

export type LockReason = (typeof LOCK_REASONS)[number]

/**
 * Reasons a caller may *request*. `startup` is the initial state, never an
 * action, so it is refused at the IPC boundary while the controller can still
 * report it as the current reason.
 */
export const LOCK_REQUEST_REASONS = [
  'user',
  'idle-timeout',
  'window-hidden',
  'system-sleep',
  'policy'
] as const

export type LockRequestReason = (typeof LOCK_REQUEST_REASONS)[number]

/** What listeners learn once a lock attempt settles. */
export interface LockEvent {
  readonly reason: LockReason
  readonly at: number
  /** False when the wipe callback failed (the shell is still locked). */
  readonly wiped: boolean
}

/** The timer surface the idle watchdog needs; injectable for tests. */
export interface LockTimerHost {
  setInterval(handler: () => void, ms: number): unknown
  clearInterval(handle: unknown): void
}

export interface AppLockOptions {
  /** Performs the wipe (drop keys, close stores). Always called at most once per lock. */
  readonly doLock: (reason: LockReason) => void | Promise<void>
  /** Idle milliseconds before auto-lock; 0 disables idle locking. Default 5 min. */
  readonly idleTimeoutMs?: number
  /** Lock when the window is hidden. Default true: a hidden secret UI is a locked one. */
  readonly lockOnHidden?: boolean
  readonly clock?: Clock
  readonly timer?: LockTimerHost
}

const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60_000

/** Real timers; `unref` is applied to the handle when the runtime supports it. */
const systemTimer: LockTimerHost = {
  setInterval: (handler, ms) => setInterval(handler, ms),
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>)
}

export class AppLockController {
  readonly #doLock: (reason: LockReason) => void | Promise<void>
  readonly #idleTimeoutMs: number
  readonly #lockOnHidden: boolean
  readonly #clock: Clock
  readonly #timer: LockTimerHost
  readonly #listeners = new Set<(event: LockEvent) => void>()

  #locked = true
  #lastReason: LockReason = 'startup'
  #lastActivityAt: number
  #timerHandle: unknown = null
  #pending: Promise<void> | null = null

  constructor(options: AppLockOptions) {
    if (typeof options?.doLock !== 'function') {
      throw new SecurityShellError('invalid-plan', 'INVALID_INPUT', 'AppLockController requires a doLock callback')
    }
    const idle = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS
    if (!Number.isFinite(idle) || idle < 0) {
      throw new SecurityShellError('invalid-plan', 'INVALID_INPUT', 'idleTimeoutMs must be a non-negative finite number', {
        idleTimeoutMs: idle
      })
    }
    this.#doLock = options.doLock
    this.#idleTimeoutMs = Math.floor(idle)
    this.#lockOnHidden = options.lockOnHidden ?? true
    this.#clock = resolveClock(options.clock)
    this.#timer = options.timer ?? systemTimer
    this.#lastActivityAt = this.#clock.now()
  }

  get isLocked(): boolean {
    return this.#locked
  }

  get lastReason(): LockReason {
    return this.#lastReason
  }

  get idleTimeoutMs(): number {
    return this.#idleTimeoutMs
  }

  /** Milliseconds since the last recorded user activity. */
  msSinceActivity(): number {
    return Math.max(0, this.#clock.now() - this.#lastActivityAt)
  }

  /**
   * Subscribe to settled lock attempts. The listener runs once per lock, never
   * for the initial locked state and never for a no-op lock while locked.
   */
  onLock(listener: (event: LockEvent) => void): () => void {
    this.#listeners.add(listener)
    return () => {
      this.#listeners.delete(listener)
    }
  }

  /** Start the idle watchdog (no-op when already running or idle locking is disabled). */
  start(): void {
    if (this.#timerHandle !== null || this.#idleTimeoutMs <= 0) return
    const tickMs = Math.max(Math.floor(this.#idleTimeoutMs / 10), 250)
    this.#timerHandle = this.#timer.setInterval(() => {
      void this.tickIdle().catch(() => undefined)
    }, tickMs)
    const handle = this.#timerHandle as { unref?: () => void } | null
    if (handle !== null && typeof handle === 'object' && typeof handle.unref === 'function') {
      handle.unref()
    }
  }

  stop(): void {
    if (this.#timerHandle === null) return
    this.#timer.clearInterval(this.#timerHandle)
    this.#timerHandle = null
  }

  /** Stop the watchdog and drop listeners (app quit / test teardown). */
  dispose(): void {
    this.stop()
    this.#listeners.clear()
  }

  /** User activity heartbeat; call (throttled) from renderer input events. */
  activity(): void {
    this.#lastActivityAt = this.#clock.now()
  }

  /** Called by the host after a successful unlock. */
  markUnlocked(): void {
    this.#locked = false
    this.#lastActivityAt = this.#clock.now()
    this.start()
  }

  /**
   * Request a lock. Idempotent while locked; coalesced while a wipe is in
   * flight. The returned promise settles with the wipe (and rejects if it
   * failed), while `isLocked` is true from the first synchronous step.
   */
  lock(reason: LockReason = 'user'): Promise<void> {
    if (this.#pending !== null) return this.#pending
    if (this.#locked) return Promise.resolve()

    this.#locked = true
    this.#lastReason = reason
    this.#lastActivityAt = this.#clock.now()
    const at = this.#lastActivityAt

    const run = (async (): Promise<void> => {
      let wiped = true
      try {
        await this.#doLock(reason)
      } catch (error) {
        wiped = false
        throw error
      } finally {
        this.#pending = null
        for (const listener of this.#listeners) {
          try {
            listener({ reason, at, wiped })
          } catch {
            // A failing listener must not take the lock down with it.
          }
        }
      }
    })()
    this.#pending = run
    // The pending promise is also consumed by callers that join it; attach a
    // no-op catch so an unobserved failure never becomes an unhandled rejection.
    void run.catch(() => undefined)
    return run
  }

  /** One idle check; exposed so tests (and a host without timers) can drive it. */
  async tickIdle(): Promise<void> {
    if (this.#locked) return
    if (this.#idleTimeoutMs > 0 && this.msSinceActivity() >= this.#idleTimeoutMs) {
      await this.lock('idle-timeout')
    }
  }

  /** Host hook: the window was hidden. */
  notifyWindowHidden(): Promise<void> {
    if (!this.#lockOnHidden) return Promise.resolve()
    return this.lock('window-hidden')
  }

  /** Host hook: the window is visible again; counts as activity, never unlocks. */
  notifyWindowShown(): void {
    this.activity()
  }

  /** Host hook: the OS is about to suspend. Always locks, hidden or not. */
  notifySystemSleep(): Promise<void> {
    return this.lock('system-sleep')
  }
}
