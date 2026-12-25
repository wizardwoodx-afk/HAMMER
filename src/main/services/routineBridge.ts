/**
 * Routine Bridge — the auto-firing seam between teammates' scheduled
 * routines and the work they hand off.
 *
 * `TeammateRoutines.dueRoutines(at)` answers "which enabled schedule
 * routines are due at this instant", firing each at most once per minute
 * (it records `lastFiredAt` on the routine as it goes). This bridge polls
 * that question on an interval and, for every routine that comes due,
 * records a pending handoff from `system` to the routine's teammate.
 * Because the once-per-minute dedupe lives in `dueRoutines` itself — not
 * here — the bridge can safely poll far more often than once a minute
 * (the default is every 30 seconds) without ever double-firing a routine
 * inside the same minute bucket.
 *
 * Failures are isolated at every step: a handoff that cannot be created
 * for one routine is logged and skipped without stopping the routines
 * behind it, a throwing `onFire` listener or a failing diary `logWork`
 * never loses an already-created handoff, and a failed poll never crashes
 * the timer. Only a `dueRoutines` failure itself propagates out of an
 * explicit `checkNow()` call; the timer path catches and logs it.
 */
import type { Handoff, TeammateRoutine, TeammateRoutines } from './teammateRoutines'

export interface RoutineFired {
  routine: TeammateRoutine
  handoff: Handoff
}

export interface RoutineBridgeDeps {
  routines: TeammateRoutines
  /**
   * Optional diary sink, shaped like a teammate worklog append. Injected
   * rather than imported so this bridge stays decoupled from whichever
   * service owns the diary. Best-effort: failures are swallowed.
   */
  logWork?: (teammateId: string, text: string) => Promise<unknown> | unknown
  /** Called once per successfully created handoff, before the diary entry. */
  onFire?: (fired: RoutineFired) => void
  /** Clock override for tests; defaults to the wall clock. */
  now?: () => Date
}

/* ── Typed errors ────────────────────────────────────────────────────────── */

export class RoutineBridgeError extends Error {
  override readonly name: string = 'RoutineBridgeError'
}

const DEFAULT_INTERVAL_MS = 30000

interface RoutineBridgeOptions {
  intervalMs?: number
}

export class RoutineBridge {
  private readonly routines: TeammateRoutines
  private readonly logWork?: RoutineBridgeDeps['logWork']
  private readonly onFire?: RoutineBridgeDeps['onFire']
  private readonly nowFn: () => Date
  private readonly intervalMs: number
  private timer: ReturnType<typeof setInterval> | null = null
  private activeChecks = 0

  constructor(deps: RoutineBridgeDeps, opts?: RoutineBridgeOptions) {
    const routines = deps?.routines
    if (
      !routines ||
      typeof routines.dueRoutines !== 'function' ||
      typeof routines.handoff !== 'function'
    ) {
      throw new RoutineBridgeError(
        'A routine bridge needs a routines service with dueRoutines and handoff.'
      )
    }
    if (deps.now !== undefined && typeof deps.now !== 'function') {
      throw new RoutineBridgeError('The routine bridge clock must be a function returning a Date.')
    }
    const intervalMs = opts?.intervalMs ?? DEFAULT_INTERVAL_MS
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
      throw new RoutineBridgeError('The routine bridge interval must be a positive number of milliseconds.')
    }
    this.routines = routines
    this.logWork = deps.logWork
    this.onFire = deps.onFire
    this.nowFn = deps.now ?? (() => new Date())
    this.intervalMs = intervalMs
  }

  get running(): boolean {
    return this.timer !== null
  }

  /**
   * Start polling: one immediate check, then a check every `intervalMs`
   * (unref'd, so the timer alone never keeps the process alive). Calling
   * `start()` while already running is a no-op. Poll failures are logged
   * via `console.warn` and never crash the timer.
   */
  start(): void {
    if (this.timer !== null) return
    this.timer = setInterval(() => {
      void this.tick()
    }, this.intervalMs)
    ;(this.timer as { unref?: () => unknown }).unref?.()
    void this.tick()
  }

  /** Stop polling. Safe to call when not running. */
  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  /**
   * Fire every routine due at `at` (or at the injected clock): one
   * `system` handoff per due routine, then the `onFire` listener, then a
   * best-effort diary entry. A routine whose handoff cannot be created is
   * logged and skipped — the returned list holds only the successes, in
   * the order they fired. Relies on `dueRoutines` for once-per-minute
   * dedupe, so repeated calls inside one minute fire nothing twice.
   */
  async checkNow(at?: Date): Promise<RoutineFired[]> {
    this.activeChecks += 1
    try {
      const due = await this.routines.dueRoutines(at ?? this.nowFn())
      const fired: RoutineFired[] = []
      for (const routine of due) {
        let handoff: Handoff
        try {
          handoff = await this.routines.handoff({
            fromTeammateId: 'system',
            toTeammateId: routine.teammateId,
            task: `Routine due: ${routine.name}`,
            payload: {
              routineId: routine.id,
              routineName: routine.name,
              trigger: { ...routine.trigger }
            }
          })
        } catch (error) {
          console.warn(
            `[routineBridge] handoff failed for routine "${routine.id}" (${routine.name}); skipping it.`,
            error
          )
          continue
        }
        const entry: RoutineFired = { routine, handoff }
        fired.push(entry)
        try {
          this.onFire?.(entry)
        } catch (error) {
          console.warn(
            `[routineBridge] onFire listener failed for routine "${routine.id}" (${routine.name}).`,
            error
          )
        }
        if (this.logWork) {
          try {
            await this.logWork(routine.teammateId, `Routine fired: ${routine.name}`)
          } catch (error) {
            console.warn(
              `[routineBridge] diary entry failed for routine "${routine.id}" (${routine.name}).`,
              error
            )
          }
        }
      }
      return fired
    } finally {
      this.activeChecks -= 1
    }
  }

  /**
   * One timer-driven poll. Skipped while a previous check is still in
   * flight so overlapping polls cannot race the once-per-minute dedupe;
   * any failure from the poll is logged and swallowed so the timer lives.
   */
  private async tick(): Promise<void> {
    if (this.activeChecks > 0) return
    try {
      await this.checkNow()
    } catch (error) {
      console.warn('[routineBridge] routine check failed; polling continues.', error)
    }
  }
}

export function createRoutineBridge(
  deps: RoutineBridgeDeps,
  opts?: RoutineBridgeOptions
): RoutineBridge {
  return new RoutineBridge(deps, opts)
}
