/**
 * The scheduler's durable run ledger, built on the per-agent task queue.
 *
 * One `AgentTaskQueue` agent per schedule id is what serializes runs: a tick
 * enqueues one run intent, claims it, starts the task, and only acks when the
 * task reaches a terminal state. A second tick during a live run is refused by
 * the queue itself (`maxConcurrentLeases = 1`) instead of an in-memory flag
 * that dies with the process, and a crash leaves a lease that `recover()`
 * reclaims at startup.
 *
 * The queue never executes anything; this adapter is the runtime port that
 * starts the task and reports completion back with ack/nack. The lease is
 * released only through those two calls.
 */
import { createHash } from 'node:crypto'
import type { CreateTaskInput, ScheduleRecord, TaskEvent, TaskStatus } from '@shared/types'
import {
  AgentTaskQueue,
  type QueueClaim,
  type QueueRecoveryReport
} from '../agent/queue'
import { nowIso } from '../util'

/** What a queued run intent declares; the queue treats it as opaque. */
export const SCHEDULE_RUN_KIND = 'schedule-run'

/** How long one scheduled run may stay silent before its lease is nacked. */
export const DEFAULT_COMPLETION_TIMEOUT_MS = 30 * 60_000

/**
 * A queue-safe agent id for one schedule.
 *
 * Queue ids are path-safe (`[A-Za-z0-9._-]`), schedule ids are not guaranteed
 * to be, so invalid characters are folded and a digest of the exact id keeps
 * distinct schedules distinct even when folding collides (`a:b` vs `a-b`).
 */
export function scheduleQueueAgentId(scheduleId: string): string {
  const safe = scheduleId.replace(/[^A-Za-z0-9._-]/g, '-').replace(/^[^A-Za-z0-9]+/, '')
  const digest = createHash('sha256').update(scheduleId).digest('hex').slice(0, 8)
  return `schedule-${(safe || 'run').slice(0, 100)}-${digest}`
}

export type ScheduleToast = (
  level: 'info' | 'success' | 'error',
  message: string,
  taskId?: string
) => void

/** The slice of the app store a scheduled run needs. */
export interface ScheduleRunStore {
  createTask(input: CreateTaskInput): Promise<{ id: string }>
  updateSchedule(
    id: string,
    patch: { lastRunAt?: string; lastTaskId?: string }
  ): Promise<ScheduleRecord>
  getTask?(id: string): { status: TaskStatus } | undefined
}

/** The slice of the agent runtime a scheduled run needs. */
export interface ScheduleRunRuntime {
  sendMessage(input: { taskId: string; text: string }): Promise<unknown>
}

export interface TaskCompletion {
  outcome: 'done' | 'error' | 'timeout'
  error?: string
}

export interface TaskCompletionTracker {
  /** Settles exactly once: a real terminal event, a failure, or the timeout. */
  result: Promise<TaskCompletion>
  /** Settle as failed, e.g. when launching the run itself threw. */
  fail(error: Error): void
}

/**
 * Watch one task until it is done or errored, or the timeout wins.
 *
 * Events are the source of truth; `readStatus` is an optional one-shot check
 * for a task that already finished before the listener was attached. Every
 * settle path clears the timer and the subscription, so a late event cannot
 * settle it twice.
 */
export function trackTaskCompletion(
  taskId: string,
  options: {
    subscribe: (listener: (event: TaskEvent) => void) => () => void
    timeoutMs: number
    readStatus?: (taskId: string) => TaskStatus | undefined
  }
): TaskCompletionTracker {
  let settled = false
  let unsubscribe: (() => void) | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let resolveResult!: (result: TaskCompletion) => void
  const result = new Promise<TaskCompletion>((resolve) => {
    resolveResult = resolve
  })

  const settle = (completion: TaskCompletion): void => {
    if (settled) return
    settled = true
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    unsubscribe?.()
    unsubscribe = null
    resolveResult(completion)
  }

  unsubscribe = options.subscribe((event) => {
    if (event.type === 'status' && event.taskId === taskId) {
      if (event.status === 'done') settle({ outcome: 'done' })
      else if (event.status === 'error') {
        settle({ outcome: 'error', ...(event.error ? { error: event.error } : {}) })
      }
    } else if (event.type === 'task' && event.task.id === taskId) {
      if (event.task.status === 'done') settle({ outcome: 'done' })
      else if (event.task.status === 'error') settle({ outcome: 'error' })
    }
  })

  const known = options.readStatus?.(taskId)
  if (known === 'done') settle({ outcome: 'done' })
  else if (known === 'error') settle({ outcome: 'error' })
  else if (!settled) timer = setTimeout(() => settle({ outcome: 'timeout' }), options.timeoutMs)

  return {
    result,
    fail(error) {
      settle({ outcome: 'error', error: error.message })
    }
  }
}

export type ScheduleSkipReason =
  | 'running'
  | 'retry-pending'
  | 'not-claimed'
  | 'start-failed'

export type ScheduleRunOutcome =
  | { status: 'succeeded'; taskId: string }
  | { status: 'failed'; taskId: string; error: string }
  | { status: 'timed-out'; taskId: string; error: string }

export interface ScheduleRunHandle {
  agentId: string
  itemId: string
  taskId: string
  /** Settles after ack/nack; it never rejects for a run failure. */
  completion: Promise<ScheduleRunOutcome>
}

export type ScheduleBeginResult =
  | { started: true; handle: ScheduleRunHandle }
  | { started: false; reason: ScheduleSkipReason }

export interface ScheduleRunQueueOptions {
  queue: AgentTaskQueue
  store: ScheduleRunStore
  runtime: ScheduleRunRuntime
  subscribe: (listener: (event: TaskEvent) => void) => () => void
  toast?: ScheduleToast
  now?: () => string
  timeoutMs?: number
  leaseOwner?: string
  log?: (message: string, error?: unknown) => void
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export class ScheduleRunQueue {
  private readonly queue: AgentTaskQueue
  private readonly store: ScheduleRunStore
  private readonly runtime: ScheduleRunRuntime
  private readonly subscribe: (listener: (event: TaskEvent) => void) => () => void
  private readonly toast: ScheduleToast
  private readonly now: () => string
  private readonly timeoutMs: number
  private readonly leaseOwner: string
  private readonly log: (message: string, error?: unknown) => void

  constructor(options: ScheduleRunQueueOptions) {
    this.queue = options.queue
    this.store = options.store
    this.runtime = options.runtime
    this.subscribe = options.subscribe
    this.toast = options.toast ?? (() => undefined)
    this.now = options.now ?? nowIso
    this.timeoutMs = options.timeoutMs ?? DEFAULT_COMPLETION_TIMEOUT_MS
    this.leaseOwner = options.leaseOwner ?? `scheduler:${process.pid}`
    this.log = options.log ?? ((message, error) => console.warn(message, error ?? ''))
  }

  /** Reclaim expired leases (and trim history) for one schedule at startup. */
  async recover(scheduleId: string): Promise<QueueRecoveryReport> {
    const agentId = scheduleQueueAgentId(scheduleId)
    const report = await this.queue.recover(agentId)
    await this.queue.prune(agentId).catch((error) => {
      this.log(`[Scheduler] Could not prune the run queue for ${scheduleId}.`, error)
    })
    return report
  }

  /**
   * One tick: claim and start a run, or refuse honestly.
   *
   * A run that is still leased refuses the tick. A previously queued intent
   * (a retry or a lease recovered after a crash) is claimed first so it is not
   * wedged behind a fresh enqueue.
   */
  async begin(record: ScheduleRecord): Promise<ScheduleBeginResult> {
    const agentId = scheduleQueueAgentId(record.id)
    const snapshot = await this.queue.snapshot(agentId)

    if (snapshot.running > 0) {
      this.toast('info', `Schedule “${record.title}” is still running; skipping this tick.`)
      return { started: false, reason: 'running' }
    }

    let claim: QueueClaim
    if (snapshot.queued > 0) {
      const existing = await this.queue.claim(agentId, this.leaseOwner)
      if (!existing) {
        this.toast(
          'info',
          `Schedule “${record.title}” has a previous run waiting to retry; skipping this tick.`
        )
        return { started: false, reason: 'retry-pending' }
      }
      claim = existing
    } else {
      const item = await this.queue.enqueue(agentId, {
        task: {
          kind: SCHEDULE_RUN_KIND,
          title: record.title,
          input: { scheduleId: record.id }
        }
      })
      const fresh = await this.queue.claim(agentId, this.leaseOwner)
      if (!fresh) {
        await this.queue.cancel(agentId, item.id, 'overlapping tick').catch((error) => {
          this.log(`[Scheduler] Could not cancel the overlapping run for ${record.id}.`, error)
        })
        this.toast('info', `Schedule “${record.title}” could not claim its run; skipping this tick.`)
        return { started: false, reason: 'not-claimed' }
      }
      claim = fresh
    }

    return this.start(record, claim)
  }

  private async start(
    record: ScheduleRecord,
    claim: QueueClaim
  ): Promise<ScheduleBeginResult> {
    let task: { id: string }
    try {
      task = await this.store.createTask({
        title: record.title,
        objective: record.prompt,
        mode: 'cowork',
        providerId: record.providerId,
        model: record.model,
        permissionMode: record.permissionMode,
        folders: record.folders
      })
    } catch (error) {
      await this.nack(claim, messageOf(error))
      this.toast('error', `Scheduled task failed to start: ${messageOf(error)}`)
      return { started: false, reason: 'start-failed' }
    }

    try {
      await this.store.updateSchedule(record.id, {
        lastRunAt: this.now(),
        lastTaskId: task.id
      })
    } catch (error) {
      // The run is still real; only its schedule metadata is stale.
      this.log(`[Scheduler] Could not record the run on schedule ${record.id}.`, error)
    }

    const tracker = trackTaskCompletion(task.id, {
      subscribe: this.subscribe,
      timeoutMs: this.timeoutMs,
      readStatus: this.store.getTask
        ? (taskId) => this.store.getTask?.(taskId)?.status
        : undefined
    })

    let launched = true
    try {
      await this.runtime.sendMessage({ taskId: task.id, text: record.prompt })
    } catch (error) {
      launched = false
      tracker.fail(error instanceof Error ? error : new Error(String(error)))
    }

    if (launched) this.toast('info', `Started scheduled task “${record.title}”.`, task.id)
    const completion = this.settle(record, claim, task.id, tracker.result)
    return {
      started: true,
      handle: { agentId: claim.agentId, itemId: claim.itemId, taskId: task.id, completion }
    }
  }

  /** Ack on done, nack on error/timeout. A lost lease is logged, never retried. */
  private async settle(
    record: ScheduleRecord,
    claim: QueueClaim,
    taskId: string,
    resultPromise: Promise<TaskCompletion>
  ): Promise<ScheduleRunOutcome> {
    const result = await resultPromise
    if (result.outcome === 'done') {
      try {
        await this.queue.ack(claim.agentId, claim.itemId, claim.lease.token, {
          summary: `schedule ${record.id} completed`
        })
        this.toast('success', `Scheduled task “${record.title}” finished.`, taskId)
        return { status: 'succeeded', taskId }
      } catch (error) {
        this.log(
          `[Scheduler] Could not ack the finished run for “${record.title}” (item ${claim.itemId}).`,
          error
        )
        return { status: 'failed', taskId, error: messageOf(error) }
      }
    }

    const error =
      result.outcome === 'timeout'
        ? `run timed out after ${Math.round(this.timeoutMs / 1000)}s`
        : (result.error ?? 'run failed')
    try {
      await this.queue.nack(claim.agentId, claim.itemId, claim.lease.token, { error })
      this.toast(
        'error',
        `Scheduled task “${record.title}” ${result.outcome === 'timeout' ? 'timed out' : 'failed'}: ${error}`,
        taskId
      )
      return result.outcome === 'timeout'
        ? { status: 'timed-out', taskId, error }
        : { status: 'failed', taskId, error }
    } catch (nackError) {
      this.log(
        `[Scheduler] Could not nack the failed run for “${record.title}” (item ${claim.itemId}).`,
        nackError
      )
      return { status: 'failed', taskId, error }
    }
  }

  private async nack(claim: QueueClaim, error: string): Promise<void> {
    await this.queue
      .nack(claim.agentId, claim.itemId, claim.lease.token, { error })
      .catch((nackError) => {
        this.log(`[Scheduler] Could not nack item ${claim.itemId}.`, nackError)
      })
  }
}
