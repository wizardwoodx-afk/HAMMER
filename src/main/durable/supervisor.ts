/**
 * SelfImpulse — supervision of long-lived tasks with crash-loop protection.
 *
 * A durable host keeps processes alive across crashes, but "keep restarting
 * it" is how a broken task eats a machine. The supervisor owns three
 * concerns, all driven by the injectable `Scheduler` so a whole crash /
 * restart timeline is testable without a real millisecond passing:
 *
 * 1. **Watched tasks.** `register(name, spawnFn, policy)` supervises any
 *    handle implementing `WatchedProcess` (a child process, a worker, an
 *    Electron utility process): an exit callback plus a best-effort stop.
 *    The supervisor never imports a process API itself.
 *
 * 2. **Restart policy.** Every crash schedules a restart after exponential
 *    backoff with jitter:
 *    `delay(n) = min(cap, base * factor^(n-1))` scaled by
 *    `[1 - jitter, 1 + jitter]` from the injected RNG. After `maxRestarts`
 *    crashes the task is SEALED (a circuit breaker): no further restarts
 *    until `unseal()`.
 *
 * 3. **Health.**
 *    - Heartbeat: tasks ping `ctx.heartbeat()`; a watchdog on the
 *      monotonic clock stops a task that misses `heartbeatTimeoutMs` (a
 *      hang is treated as a crash and enters the same backoff path).
 *    - Crash loop: `crashLoopRestarts` crashes inside `crashLoopWindowMs`
 *      escalate a `crash-loop` event once per window, before the seal.
 *
 * Public surface: `WatchedProcess`, `SpawnContext`, `SpawnFn`,
 * `RestartPolicy`, `DEFAULT_RESTART_POLICY`, `TaskState`, `TaskStatus`,
 * `SupervisorEvent`, `WatchedTask`, `TaskSupervisor`.
 */
import { SelfImpulseError } from '@shared/sovereign'
import type { Scheduler, TimerCancel } from './scheduler'
import { resolveScheduler } from './scheduler'

/** What the supervisor needs from a supervised process handle. */
export interface WatchedProcess {
  /** Register an exit listener; returns its unregister function. */
  onExit(callback: (info: { code: number | null; signal: string | null }) => void): () => void
  /** Best-effort stop (kill). The exit callback must eventually fire. */
  stop(): void
}

/** Handed to every spawn call. */
export interface SpawnContext {
  /** The registered task name. */
  task: string
  /** Ping the heartbeat watchdog: "still alive". */
  heartbeat(): void
  /** The supervisor's monotonic clock. */
  now(): number
}

/** Produces the process handle for one launch attempt. */
export type SpawnFn = (ctx: SpawnContext) => WatchedProcess | Promise<WatchedProcess>

/** Restart/health tuning of one task. */
export interface RestartPolicy {
  /** Crashes tolerated before sealing (default 5). */
  maxRestarts?: number
  /** First restart delay in ms (default 100). */
  backoffBaseMs?: number
  /** Backoff growth factor (default 2). */
  backoffFactor?: number
  /** Backoff ceiling in ms (default 30_000). */
  backoffMaxMs?: number
  /** Jitter ratio in [0, 1) (default 0.25). */
  jitterRatio?: number
  /** Restarts inside the window that escalate a crash loop (default 5). */
  crashLoopRestarts?: number
  /** The crash-loop window in ms (default 60_000). */
  crashLoopWindowMs?: number
  /** Heartbeat watchdog timeout in ms (0 disables, default 0). */
  heartbeatTimeoutMs?: number
  /** Watchdog tick interval (default max(10, timeout / 2)). */
  heartbeatCheckIntervalMs?: number
}

/** Fully resolved policy. */
export const DEFAULT_RESTART_POLICY: Required<RestartPolicy> = {
  maxRestarts: 5,
  backoffBaseMs: 100,
  backoffFactor: 2,
  backoffMaxMs: 30_000,
  jitterRatio: 0.25,
  crashLoopRestarts: 5,
  crashLoopWindowMs: 60_000,
  heartbeatTimeoutMs: 0,
  heartbeatCheckIntervalMs: 0
}

/** Lifecycle state of one watched task. */
export type TaskState = 'registered' | 'starting' | 'running' | 'backoff' | 'sealed' | 'stopped'

/** A point-in-time view of one task. */
export interface TaskStatus {
  name: string
  state: TaskState
  restarts: number
  lastExit: { code: number | null; signal: string | null } | null
  lastHeartbeatAt: number | null
  nextRestartAt: number | null
}

/** Everything the supervisor reports to its host. */
export type SupervisorEvent =
  | { type: 'started'; name: string; at: number }
  | { type: 'spawned'; name: string; at: number }
  | { type: 'exited'; name: string; at: number; code: number | null; signal: string | null; restarts: number }
  | { type: 'restart-scheduled'; name: string; at: number; delayMs: number; restarts: number }
  | { type: 'crash-loop'; name: string; at: number; restartsInWindow: number; windowMs: number }
  | { type: 'sealed'; name: string; at: number; restarts: number }
  | { type: 'heartbeat-missed'; name: string; at: number; lastHeartbeatAt: number | null; timeoutMs: number }
  | { type: 'spawn-failed'; name: string; at: number; error: string }
  | { type: 'stopped'; name: string; at: number }

/** Callback for the supervisor's event stream. */
export type SupervisorEventCallback = (event: SupervisorEvent) => void

/** The handle `TaskSupervisor.register` returns. */
export interface WatchedTask {
  readonly name: string
  /** Launch the task (idempotent guard: throws when already active/sealed). */
  start(): void
  /** Orderly stop: no restart, timers cancelled. */
  stop(): void
  /** Intentional immediate restart (no backoff, no restart counter bump). */
  restart(): void
  /** Clear the sealed state and the restart history. */
  unseal(): void
  status(): TaskStatus
  /** Fires once when the task seals. */
  onSealed(callback: (status: TaskStatus) => void): WatchedTask
  /** Fires on crash-loop escalation (once per window). */
  onCrashLoop(callback: (info: { restartsInWindow: number; windowMs: number }) => void): WatchedTask
}

/** One supervised task's state machine. */
class WatchedTaskImpl implements WatchedTask {
  readonly name: string
  private readonly supervisor: TaskSupervisor
  private readonly spawnFn: SpawnFn
  private readonly policy: Required<RestartPolicy>
  private readonly scheduler: Scheduler
  private readonly rand: () => number

  private taskState: TaskState = 'registered'
  private restarts = 0
  private exitHistory: number[] = []
  private lastExitInfo: { code: number | null; signal: string | null } | null = null
  private lastHeartbeatAt: number | null = null
  private stopping = false
  private proc: WatchedProcess | null = null
  private unregisterExit: (() => void) | null = null
  private restartTimer: TimerCancel | null = null
  private heartbeatTimer: TimerCancel | null = null
  private nextRestartAt: number | null = null
  private crashLoopFiredAt = -Infinity
  private sealedCallback: ((status: TaskStatus) => void) | null = null
  private crashLoopCallback: ((info: { restartsInWindow: number; windowMs: number }) => void) | null = null
  private spawnSerial = 0

  constructor(
    name: string,
    spawnFn: SpawnFn,
    policy: Required<RestartPolicy>,
    supervisor: TaskSupervisor,
    scheduler: Scheduler,
    rand: () => number
  ) {
    this.name = name
    this.spawnFn = spawnFn
    this.policy = policy
    this.supervisor = supervisor
    this.scheduler = scheduler
    this.rand = rand
  }

  status(): TaskStatus {
    return {
      name: this.name,
      state: this.taskState,
      restarts: this.restarts,
      lastExit: this.lastExitInfo,
      lastHeartbeatAt: this.lastHeartbeatAt,
      nextRestartAt: this.nextRestartAt
    }
  }

  onSealed(callback: (status: TaskStatus) => void): WatchedTask {
    this.sealedCallback = callback
    return this
  }

  onCrashLoop(callback: (info: { restartsInWindow: number; windowMs: number }) => void): WatchedTask {
    this.crashLoopCallback = callback
    return this
  }

  start(): void {
    if (this.taskState === 'running' || this.taskState === 'starting' || this.taskState === 'backoff') {
      throw new SelfImpulseError('INVALID_INPUT', `task ${this.name} is already active`, {
        details: { name: this.name, state: this.taskState }
      })
    }
    if (this.taskState === 'sealed') {
      throw new SelfImpulseError('INVALID_INPUT', `task ${this.name} is sealed — unseal it first`, {
        details: { name: this.name }
      })
    }
    this.stopping = false
    this.spawn()
  }

  stop(): void {
    if (this.taskState === 'registered' || this.taskState === 'stopped') {
      this.taskState = 'stopped'
      return
    }
    this.stopping = true
    this.cancelRestartTimer()
    this.cancelHeartbeatTimer()
    if (this.proc !== null) {
      try {
        this.proc.stop()
      } catch {
        // best effort; the fallback below cannot hang on it
      }
      // The handle may never deliver its exit callback after stop(): force
      // the transition. If stop() delivered the exit synchronously, the
      // state already moved and this guard skips the double transition.
      const stateAfterStop = this.taskState as TaskState
      if (stateAfterStop !== 'stopped' && stateAfterStop !== 'sealed') this.forceStopped()
    } else {
      this.forceStopped()
    }
  }

  restart(): void {
    if (this.taskState === 'sealed') {
      throw new SelfImpulseError('INVALID_INPUT', `task ${this.name} is sealed — unseal it first`, {
        details: { name: this.name }
      })
    }
    this.stopping = false
    this.cancelRestartTimer()
    this.cancelHeartbeatTimer()
    if (this.proc !== null) {
      // Detach the exit listener BEFORE stop(): a synchronous handle may
      // deliver the exit inside stop(), and an intentional restart must not
      // count as a crash.
      this.unregisterExit?.()
      this.unregisterExit = null
      try {
        this.proc.stop()
      } catch {
        // best effort
      }
      this.proc = null
    }
    this.taskState = 'stopped'
    this.spawn()
  }

  unseal(): void {
    if (this.taskState !== 'sealed') {
      throw new SelfImpulseError('INVALID_INPUT', `task ${this.name} is not sealed`, {
        details: { name: this.name, state: this.taskState }
      })
    }
    this.restarts = 0
    this.exitHistory = []
    this.nextRestartAt = null
    this.taskState = 'stopped'
  }

  // -- spawning ------------------------------------------------------------

  private spawn(): void {
    this.taskState = 'starting'
    const serial = ++this.spawnSerial
    const ctx: SpawnContext = {
      task: this.name,
      heartbeat: () => {
        this.lastHeartbeatAt = this.scheduler.now()
      },
      now: () => this.scheduler.now()
    }
    let result: WatchedProcess | Promise<WatchedProcess>
    try {
      result = this.spawnFn(ctx)
    } catch (cause) {
      this.handleSpawnFailure(serial, cause)
      return
    }
    if (result instanceof Promise) {
      result.then(
        (proc) => this.adoptProcess(serial, proc),
        (cause: unknown) => this.handleSpawnFailure(serial, cause)
      )
      return
    }
    this.adoptProcess(serial, result)
  }

  private handleSpawnFailure(serial: number, cause: unknown): void {
    if (serial !== this.spawnSerial) return
    this.emit({
      type: 'spawn-failed',
      name: this.name,
      at: this.scheduler.now(),
      error: cause instanceof Error ? cause.message : String(cause)
    })
    // A spawn that throws is a crash like any other (it enters backoff).
    this.handleExit({ code: null, signal: null })
  }

  private adoptProcess(serial: number, proc: WatchedProcess): void {
    if (serial !== this.spawnSerial) return
    if (this.stopping) return
    this.proc = proc
    this.lastHeartbeatAt = this.scheduler.now()
    this.unregisterExit = proc.onExit((info) => {
      if (serial !== this.spawnSerial) return
      this.handleExit(info)
    })
    this.taskState = 'running'
    this.emit({ type: 'spawned', name: this.name, at: this.scheduler.now() })
    this.emit({ type: 'started', name: this.name, at: this.scheduler.now() })
    this.armHeartbeatWatchdog()
  }

  private handleExit(info: { code: number | null; signal: string | null }): void {
    const wasStopping = this.stopping
    this.unregisterExit?.()
    this.unregisterExit = null
    this.proc = null
    this.cancelHeartbeatTimer()
    this.lastExitInfo = { code: info.code, signal: info.signal }
    if (wasStopping) {
      this.forceStopped()
      return
    }
    this.emit({
      type: 'exited',
      name: this.name,
      at: this.scheduler.now(),
      code: info.code,
      signal: info.signal,
      restarts: this.restarts
    })
    this.restarts += 1
    this.exitHistory.push(this.scheduler.now())
    this.checkCrashLoop()
    if (this.restarts >= this.policy.maxRestarts) {
      this.seal()
      return
    }
    this.scheduleRestart()
  }

  private forceStopped(): void {
    this.taskState = 'stopped'
    this.nextRestartAt = null
    this.cancelRestartTimer()
    this.cancelHeartbeatTimer()
    this.emit({ type: 'stopped', name: this.name, at: this.scheduler.now() })
  }

  private seal(): void {
    this.taskState = 'sealed'
    this.nextRestartAt = null
    this.cancelRestartTimer()
    this.cancelHeartbeatTimer()
    this.emit({ type: 'sealed', name: this.name, at: this.scheduler.now(), restarts: this.restarts })
    if (this.sealedCallback !== null) {
      const callback = this.sealedCallback
      this.sealedCallback = null
      callback(this.status())
    }
  }

  // -- backoff + crash loop -------------------------------------------------

  /**
   * Exponential backoff with jitter:
   * `d(n) = min(cap, base * factor^(n-1))` for n = restarts,
   * scaled into `[d(1-j), min(cap, d(1+j))]`.
   */
  computeBackoffMs(): number {
    const n = Math.max(1, this.restarts)
    const raw = this.policy.backoffBaseMs * Math.pow(this.policy.backoffFactor, n - 1)
    const capped = Math.min(this.policy.backoffMaxMs, raw)
    const jitter = this.policy.jitterRatio
    if (jitter <= 0) return Math.round(capped)
    const uniform = this.rand() * 2 - 1
    const jittered = capped * (1 + uniform * jitter)
    const low = capped * (1 - jitter)
    const high = Math.min(this.policy.backoffMaxMs, capped * (1 + jitter))
    return Math.round(Math.min(high, Math.max(low, jittered)))
  }

  private scheduleRestart(): void {
    const delayMs = this.computeBackoffMs()
    this.taskState = 'backoff'
    this.nextRestartAt = this.scheduler.now() + delayMs
    this.emit({
      type: 'restart-scheduled',
      name: this.name,
      at: this.scheduler.now(),
      delayMs,
      restarts: this.restarts
    })
    this.restartTimer = this.scheduler.setTimeout(() => {
      this.restartTimer = null
      this.nextRestartAt = null
      if (this.taskState !== 'backoff' || this.stopping) return
      this.emit({ type: 'started', name: this.name, at: this.scheduler.now() })
      this.spawn()
    }, delayMs)
  }

  /** Escalate at most once per window when crashes cluster. */
  private checkCrashLoop(): void {
    const now = this.scheduler.now()
    const inWindow = this.exitHistory.filter((t) => now - t <= this.policy.crashLoopWindowMs)
    if (inWindow.length < this.policy.crashLoopRestarts) return
    if (now - this.crashLoopFiredAt <= this.policy.crashLoopWindowMs) return
    this.crashLoopFiredAt = now
    this.emit({
      type: 'crash-loop',
      name: this.name,
      at: now,
      restartsInWindow: inWindow.length,
      windowMs: this.policy.crashLoopWindowMs
    })
    this.crashLoopCallback?.({ restartsInWindow: inWindow.length, windowMs: this.policy.crashLoopWindowMs })
  }

  // -- heartbeat watchdog ---------------------------------------------------

  private armHeartbeatWatchdog(): void {
    if (this.policy.heartbeatTimeoutMs <= 0) return
    const interval =
      this.policy.heartbeatCheckIntervalMs > 0
        ? this.policy.heartbeatCheckIntervalMs
        : Math.max(10, Math.floor(this.policy.heartbeatTimeoutMs / 2))
    this.cancelHeartbeatTimer()
    this.heartbeatTimer = this.scheduler.setTimeout(() => {
      this.heartbeatTimer = null
      if (this.taskState !== 'running') return
      const now = this.scheduler.now()
      const last = this.lastHeartbeatAt ?? now
      if (now - last > this.policy.heartbeatTimeoutMs) {
        this.emit({
          type: 'heartbeat-missed',
          name: this.name,
          at: now,
          lastHeartbeatAt: this.lastHeartbeatAt,
          timeoutMs: this.policy.heartbeatTimeoutMs
        })
        try {
          this.proc?.stop()
        } catch {
          // best effort
        }
        if (this.proc !== null) {
          // The handle ignored stop(): force crash semantics ourselves.
          // (If stop() delivered the exit synchronously, proc is already null.)
          this.handleExit({ code: null, signal: 'HBKILL' })
        }
        return
      }
      this.armHeartbeatWatchdog()
    }, interval)
  }

  private cancelHeartbeatTimer(): void {
    if (this.heartbeatTimer !== null) {
      this.heartbeatTimer()
      this.heartbeatTimer = null
    }
  }

  private cancelRestartTimer(): void {
    if (this.restartTimer !== null) {
      this.restartTimer()
      this.restartTimer = null
    }
    this.nextRestartAt = null
  }

  private emit(event: SupervisorEvent): void {
    this.supervisor.emitEvent(event)
  }
}

/** Options for a `TaskSupervisor`. */
export interface TaskSupervisorOptions {
  /** Time seam (tests inject `ManualScheduler`). */
  scheduler?: Scheduler
  /** RNG for backoff jitter (default Math.random). */
  rand?: () => number
  /** Event sink for the host. */
  onEvent?: SupervisorEventCallback
}

/** The registry of watched tasks and the event stream. */
export class TaskSupervisor {
  private readonly tasks = new Map<string, WatchedTaskImpl>()
  private readonly scheduler: Scheduler
  private readonly rand: () => number
  private readonly onEvent: SupervisorEventCallback | null

  constructor(options: TaskSupervisorOptions = {}) {
    this.scheduler = resolveScheduler(options.scheduler)
    this.rand = options.rand ?? Math.random
    this.onEvent = options.onEvent ?? null
  }

  /** Register a task under a unique name with a resolved policy. */
  register(name: string, spawnFn: SpawnFn, policy: RestartPolicy = {}): WatchedTask {
    if (typeof name !== 'string' || name.length === 0 || name.length > 256) {
      throw new SelfImpulseError('INVALID_INPUT', 'task name must be a non-empty string (max 256 chars)')
    }
    if (typeof spawnFn !== 'function') {
      throw new SelfImpulseError('INVALID_INPUT', 'spawnFn must be a function')
    }
    if (this.tasks.has(name)) {
      throw new SelfImpulseError('CONFLICT', `task ${name} is already registered`, { details: { name } })
    }
    const full: Required<RestartPolicy> = { ...DEFAULT_RESTART_POLICY, ...stripUndefined(policy) }
    if (full.maxRestarts < 1) {
      throw new SelfImpulseError('INVALID_INPUT', 'maxRestarts must be at least 1')
    }
    if (full.backoffBaseMs <= 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'backoffBaseMs must be positive')
    }
    if (full.backoffFactor < 1) {
      throw new SelfImpulseError('INVALID_INPUT', 'backoffFactor must be at least 1')
    }
    if (full.backoffMaxMs < full.backoffBaseMs) {
      throw new SelfImpulseError('INVALID_INPUT', 'backoffMaxMs must be at least backoffBaseMs')
    }
    if (full.jitterRatio < 0 || full.jitterRatio >= 1) {
      throw new SelfImpulseError('INVALID_INPUT', 'jitterRatio must be in [0, 1)')
    }
    if (full.crashLoopRestarts < 2) {
      throw new SelfImpulseError('INVALID_INPUT', 'crashLoopRestarts must be at least 2')
    }
    if (full.crashLoopWindowMs <= 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'crashLoopWindowMs must be positive')
    }
    if (full.heartbeatTimeoutMs < 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'heartbeatTimeoutMs must be >= 0')
    }
    if (full.heartbeatTimeoutMs > 0 && full.heartbeatCheckIntervalMs < 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'heartbeatCheckIntervalMs must be >= 0')
    }
    const task = new WatchedTaskImpl(name, spawnFn, full, this, this.scheduler, this.rand)
    this.tasks.set(name, task)
    return task
  }

  /** Statuses of every task, sorted by name. */
  listTasks(): TaskStatus[] {
    return [...this.tasks.values()].map((task) => task.status()).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  }

  /** One registered task by name, or null. */
  task(name: string): WatchedTask | null {
    return this.tasks.get(name) ?? null
  }

  /** Number of registered tasks. */
  get taskCount(): number {
    return this.tasks.size
  }

  /** Orderly stop of every task (app shutdown). */
  shutdownAll(): void {
    for (const task of this.tasks.values()) {
      try {
        task.stop()
      } catch {
        // sealed/registered tasks have nothing to stop
      }
    }
  }

  /** Deliver one event to the host callback. */
  emitEvent(event: SupervisorEvent): void {
    this.onEvent?.(event)
  }
}

/** Drop explicitly-undefined policy members so defaults apply. */
function stripUndefined(policy: RestartPolicy): RestartPolicy {
  const out: RestartPolicy = {}
  for (const key of Object.keys(policy) as Array<keyof RestartPolicy>) {
    if (policy[key] !== undefined) (out as Record<string, unknown>)[key] = policy[key]
  }
  return out
}
