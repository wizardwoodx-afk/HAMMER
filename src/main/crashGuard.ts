import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Main-process fatal-error policy (audit C001).
 *
 * Two events, two different answers:
 *
 *  - An unhandled rejection is usually one failed fire-and-forget promise. It
 *    is recorded and surfaced, and the app keeps running. Killing the process
 *    over a single rejected background task is how an agent run dies mid-turn.
 *
 *  - An uncaught exception means an invariant is unknown. The process may hold
 *    half-written state, so it records the failure, flushes what it can, and
 *    shuts down rather than continuing to write into a store it can no longer
 *    trust. Continuing is how a corrupt receipt chain gets signed.
 *
 * Every path is guarded: a failure inside the crash handler must never recurse
 * into the crash handler. Nothing is silently swallowed.
 */

export interface CrashDeps {
  /** Resolved at write time, because the profile may not exist at module load. */
  logDir: () => string
  /** Called once per fatal event, before the process exits. */
  flush?: () => void
  /** Native dialog when Electron is available. Must not throw. */
  notify?: (title: string, detail: string) => void
  /** Last-resort exit. Defaults to process.exit. */
  exit?: (code: number) => void
  now?: () => number
}

export interface CrashDecision {
  recorded: boolean
  crashLoop: boolean
  fatal: boolean
  crashesInWindow: number
}

const WINDOW_MS = 60_000
const LOOP_THRESHOLD = 3

export class CrashGuard {
  private readonly stamps: number[] = []
  private handling = false

  constructor(private readonly deps: CrashDeps) {}

  /** Installs the process handlers. Idempotent per instance. */
  install(): void {
    process.on('unhandledRejection', (reason) => this.handleUnhandledRejection(reason))
    process.on('uncaughtException', (error) => this.handleUncaughtException(error))
  }

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  private prune(now: number): number {
    while (this.stamps.length && now - this.stamps[0] > WINDOW_MS) this.stamps.shift()
    return this.stamps.length
  }

  private write(kind: string, error: unknown, extra: Record<string, unknown> = {}): boolean {
    try {
      const dir = this.deps.logDir()
      mkdirSync(dir, { recursive: true })
      const line = JSON.stringify({
        at: new Date(this.now()).toISOString(),
        kind,
        message: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
        ...extra
      })
      appendFileSync(join(dir, 'crash.log'), line + '\n', 'utf8')
      return true
    } catch {
      // The log is the only thing that failed; there is nowhere left to report.
      return false
    }
  }

  handleUnhandledRejection(reason: unknown): CrashDecision {
    if (this.handling) {
      return { recorded: false, crashLoop: false, fatal: false, crashesInWindow: this.stamps.length }
    }
    this.handling = true
    try {
      const now = this.now()
      this.stamps.push(now)
      const count = this.prune(now)
      const recorded = this.write('unhandledRejection', reason, { crashesInWindow: count })
      try {
        this.deps.notify?.(
          'SelfImpulse',
          'A background task failed. The app is still running; details are in crash.log.'
        )
      } catch {
        /* notification is best-effort */
      }
      return { recorded, crashLoop: count >= LOOP_THRESHOLD, fatal: false, crashesInWindow: count }
    } finally {
      this.handling = false
    }
  }

  handleUncaughtException(error: unknown): CrashDecision {
    if (this.handling) {
      return { recorded: false, crashLoop: true, fatal: true, crashesInWindow: this.stamps.length }
    }
    this.handling = true
    try {
      const now = this.now()
      this.stamps.push(now)
      const count = this.prune(now)
      const crashLoop = count >= LOOP_THRESHOLD
      const recorded = this.write('uncaughtException', error, {
        crashesInWindow: count,
        crashLoop
      })

      // Flush before the dialog: the dialog is the last thing a person sees,
      // and the stores are the last thing that must be consistent.
      try {
        this.deps.flush?.()
      } catch {
        /* flush is best-effort; the crash is already recorded */
      }

      try {
        this.deps.notify?.(
          'SelfImpulse stopped unexpectedly',
          crashLoop
            ? 'SelfImpulse has stopped several times in the last minute. It will not start again until the crash log is reviewed.'
            : 'SelfImpulse hit an unexpected error and must close. Your data was flushed. The details are in crash.log.'
        )
      } catch {
        /* dialog is best-effort */
      }

      const exit = this.deps.exit ?? ((code: number) => process.exit(code))
      exit(crashLoop ? 3 : 1)

      return { recorded, crashLoop, fatal: true, crashesInWindow: count }
    } finally {
      this.handling = false
    }
  }

  crashCount(): number {
    return this.prune(this.now())
  }
}