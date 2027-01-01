/**
 * Watchdog and stall watch: deadline enforcement around async work, and
 * progress tracking over long-running guards.
 *
 * The watchdog is the one component in this family allowed to own a timer,
 * and even that timer comes from an injected Scheduler - `systemScheduler`
 * in production, `ManualScheduler` in tests - so deadline behavior is
 * deterministic. Guarded work receives an AbortSignal that fires when the
 * deadline (or the caller's own signal) does.
 *
 * The stall watch is the archive's guard mechanism without timers: the
 * caller reports progress and sweeps for silence at stamped times.
 */

import { assertTimestamp, systemClock, systemScheduler, type Clock, type Scheduler, type TimerHandle } from './clock.js'
import {
  ResilienceArgumentError,
  UnknownIdError,
  WatchdogAbortedError,
  WatchdogTimeoutError,
  abortReason
} from './errors.js'

/** Default deadline for guarded work. */
export const DEFAULT_WATCHDOG_DEADLINE_MS = 60_000

/** Construction options for a Watchdog. */
export interface WatchdogOptions {
  readonly clock?: Clock
  readonly scheduler?: Scheduler
  readonly defaultDeadlineMs?: number
}

/** Per-guard options. */
export interface GuardOptions {
  readonly deadlineMs?: number
  readonly label?: string
  /** The caller's own cancellation signal. */
  readonly signal?: AbortSignal
}

/** Watchdog counters. */
export interface WatchdogStats {
  readonly guards: number
  readonly timeouts: number
  readonly aborts: number
}

/**
 * Enforce a deadline around one piece of async work.
 *
 * Resolves or rejects with the work's own outcome when it settles in time;
 * rejects with a typed timeout error when the deadline wins. The work
 * receives an AbortSignal and should stop when it fires. A late result or
 * failure from the work after a timeout is ignored, never surfaced as an
 * unhandled rejection.
 */
export class Watchdog {
  private readonly clock: Clock
  private readonly scheduler: Scheduler
  private readonly defaultDeadlineMs: number
  private guards = 0
  private timeouts = 0
  private aborts = 0

  constructor(options: WatchdogOptions = {}) {
    const deadline = options.defaultDeadlineMs ?? DEFAULT_WATCHDOG_DEADLINE_MS
    if (!Number.isFinite(deadline) || deadline <= 0) {
      throw new ResilienceArgumentError('defaultDeadlineMs must be a finite number > 0', { deadline })
    }
    this.clock = options.clock ?? systemClock
    this.scheduler = options.scheduler ?? systemScheduler
    this.defaultDeadlineMs = deadline
  }

  /** Run `work` under a deadline; see the class note for the settlement rules. */
  guard<T>(work: (signal: AbortSignal) => Promise<T> | T, options: GuardOptions = {}): Promise<T> {
    const deadlineMs = options.deadlineMs ?? this.defaultDeadlineMs
    if (!Number.isFinite(deadlineMs) || deadlineMs <= 0) {
      return Promise.reject(
        new ResilienceArgumentError('deadlineMs must be a finite number > 0', { deadlineMs: String(deadlineMs) })
      )
    }
    const label = options.label ?? 'unnamed'
    const caller = options.signal
    if (caller?.aborted) {
      this.aborts++
      return Promise.reject(new WatchdogAbortedError(label, abortReason(caller)))
    }

    const startedAt = this.clock.now()
    const controller = new AbortController()
    this.guards++

    return new Promise<T>((resolve, reject) => {
      let settled = false
      let timer: TimerHandle | null = null

      const settle = (): boolean => {
        if (settled) return false
        settled = true
        if (timer !== null) this.scheduler.clearTimer(timer)
        caller?.removeEventListener('abort', onCallerAbort)
        return true
      }

      const onCallerAbort = (): void => {
        if (!settle()) return
        this.aborts++
        controller.abort(caller?.reason)
        reject(new WatchdogAbortedError(label, abortReason(caller)))
      }

      caller?.addEventListener('abort', onCallerAbort, { once: true })

      timer = this.scheduler.setTimer(deadlineMs, () => {
        if (!settle()) return
        this.timeouts++
        const reason = new Error(`watchdog deadline of ${deadlineMs} ms expired for "${label}"`)
        controller.abort(reason)
        reject(new WatchdogTimeoutError(label, deadlineMs, this.clock.now() - startedAt))
      })

      Promise.resolve()
        .then(() => work(controller.signal))
        .then(
          (value) => {
            if (settle()) resolve(value)
          },
          (error: unknown) => {
            if (settle()) reject(error)
          }
        )
    })
  }

  /** Counters since construction. */
  stats(): WatchdogStats {
    return { guards: this.guards, timeouts: this.timeouts, aborts: this.aborts }
  }
}

/** One stall guard's configuration. */
export interface StallGuardSpec {
  readonly id: string
  /** Silence after which the guard intervenes, in milliseconds. */
  readonly stallTimeoutMs: number
  /** What the intervention does, e.g. 'kill' or 'backpressure'. */
  readonly action: string
}

/** One recorded intervention. */
export interface StallRecord {
  readonly guardId: string
  readonly what: string
  readonly action: string
  readonly stalledMs: number
  readonly at: number
}

/** Progress tracking over guarded things, with a sweep that records stalls. */
export class StallWatch {
  private readonly guards = new Map<
    string,
    { readonly spec: StallGuardSpec; lastProgressAt: number; interventions: number }
  >()
  private readonly log: StallRecord[] = []
  private readonly recordLimit: number

  constructor(options: { recordLimit?: number } = {}) {
    const limit = options.recordLimit ?? 100
    if (!Number.isInteger(limit) || limit < 1) {
      throw new ResilienceArgumentError('recordLimit must be an integer >= 1', { limit })
    }
    this.recordLimit = limit
  }

  /** Register a guard and mark progress at `at`. */
  watch(spec: StallGuardSpec, at: number): void {
    assertTimestamp(at)
    if (!spec.id.trim()) throw new ResilienceArgumentError('stall guard id must be a non-empty string')
    if (!Number.isFinite(spec.stallTimeoutMs) || spec.stallTimeoutMs <= 0) {
      throw new ResilienceArgumentError(`stall guard "${spec.id}" needs a positive stallTimeoutMs`, {
        stallTimeoutMs: spec.stallTimeoutMs
      })
    }
    if (!spec.action.trim()) {
      throw new ResilienceArgumentError(`stall guard "${spec.id}" must name its action`)
    }
    if (this.guards.has(spec.id)) {
      throw new ResilienceArgumentError(`stall guard "${spec.id}" is already watching`, { guardId: spec.id })
    }
    this.guards.set(spec.id, { spec, lastProgressAt: at, interventions: 0 })
  }

  /** Report progress on a watched thing; any activity counts. */
  progress(id: string, at: number): void {
    assertTimestamp(at)
    this.require(id).lastProgressAt = at
  }

  /** Whether the guard's silence exceeds its timeout at `at`. */
  stalled(id: string, at: number): boolean {
    assertTimestamp(at)
    const entry = this.require(id)
    return at - entry.lastProgressAt > entry.spec.stallTimeoutMs
  }

  /** Sweep every guard at `at`; stalled guards intervene and restart their clock. */
  sweep(at: number): readonly StallRecord[] {
    assertTimestamp(at)
    const fired: StallRecord[] = []
    for (const entry of this.guards.values()) {
      const stalledMs = at - entry.lastProgressAt
      if (stalledMs <= entry.spec.stallTimeoutMs) continue
      entry.interventions++
      entry.lastProgressAt = at
      const record: StallRecord = {
        guardId: entry.spec.id,
        what: entry.spec.id,
        action: entry.spec.action,
        stalledMs,
        at
      }
      this.log.push(record)
      if (this.log.length > this.recordLimit) this.log.shift()
      fired.push(record)
    }
    return fired
  }

  /** Recent interventions, oldest first. */
  records(limit = 20): readonly StallRecord[] {
    if (!Number.isInteger(limit) || limit < 0) {
      throw new ResilienceArgumentError('records(limit) needs an integer >= 0', { limit })
    }
    if (limit === 0) return []
    return this.log.slice(-limit)
  }

  /** Guard ids currently watching. */
  ids(): readonly string[] {
    return [...this.guards.keys()]
  }

  /** What one guard has done. */
  stats(id?: string): { guards: number; interventions: number } {
    if (id !== undefined) {
      const entry = this.require(id)
      return { guards: 1, interventions: entry.interventions }
    }
    let interventions = 0
    for (const entry of this.guards.values()) interventions += entry.interventions
    return { guards: this.guards.size, interventions }
  }

  private require(id: string): { readonly spec: StallGuardSpec; lastProgressAt: number; interventions: number } {
    const entry = this.guards.get(id)
    if (!entry) throw new UnknownIdError('stall guard', id, this.ids())
    return entry
  }
}
