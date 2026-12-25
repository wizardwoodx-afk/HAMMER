import cron, { type ScheduledTask } from 'node-cron'
import type { CreateScheduleInput, CreateTaskInput, PermissionMode, ScheduleRecord, TaskEvent, TaskStatus } from '@shared/types'
import { normalizeSchedulePromptKey, parseScheduleIntent, type ScheduleIntent } from './scheduleIntent'
import { store } from '../store'
import { agentRuntime } from '../agent/runtime'
import { nowIso } from '../util'
import { subscribeTaskEvents, toast } from '../emitter'
import { AgentTaskQueue, QUEUE_HARD_LIMITS } from '../agent/queue'
import { windowsTaskScheduler } from './taskScheduler/windowsTaskScheduler'
import {
  DEFAULT_COMPLETION_TIMEOUT_MS,
  ScheduleRunQueue,
  type ScheduleRunHandle,
  type ScheduleToast
} from './schedulerQueue'

/** The slice of the app store the scheduler uses. */
export interface SchedulerStore {
  listSchedules(): ScheduleRecord[]
  getSchedule(id: string): ScheduleRecord | undefined
  createSchedule(input: CreateScheduleInput): Promise<ScheduleRecord>
  createTask(input: CreateTaskInput): Promise<{ id: string }>
  updateSchedule(
    id: string,
    patch: { lastRunAt?: string; lastTaskId?: string; enabled?: boolean; oneShot?: boolean }
  ): Promise<ScheduleRecord>
  getTask?(id: string): { status: TaskStatus } | undefined
}

/** The slice of the agent runtime the scheduler uses. */
export interface SchedulerRuntime {
  sendMessage(input: { taskId: string; text: string }): Promise<unknown>
}

export interface SchedulerOptions {
  store?: SchedulerStore
  runtime?: SchedulerRuntime
  /** Inject a prepared queue (tests); otherwise one is built from the profile. */
  queue?: AgentTaskQueue
  /** Queue directory override; ignored when `queue` is given. */
  queueRootDir?: string
  subscribe?: (listener: (event: TaskEvent) => void) => () => void
  toast?: ScheduleToast
  now?: () => string
  log?: (message: string, error?: unknown) => void
  /** Bounded wait for a run to reach a terminal state before nacking it. */
  completionTimeoutMs?: number
}

/**
 * Cron entry points for schedule records.
 *
 * Each tick goes through a durable per-schedule queue, so a run is serialized
 * by its lease rather than an in-memory set, and the outcome is acked or
 * nacked only after the task really reaches a terminal state.
 */
export class Scheduler {
  private jobs = new Map<string, ScheduledTask>()
  private initialized = false
  private initPromise: Promise<void> | null = null
  private readonly store: SchedulerStore
  private readonly runQueue: ScheduleRunQueue
  private readonly toast: ScheduleToast
  private readonly now: () => string
  private readonly log: (message: string, error?: unknown) => void

  constructor(options: SchedulerOptions = {}) {
    this.store = options.store ?? store
    this.toast = options.toast ?? toast
    this.now = options.now ?? nowIso
    this.log =
      options.log ??
      ((message, error) => {
        if (error === undefined) console.log(message)
        else console.warn(message, error)
      })
    const timeoutMs = options.completionTimeoutMs ?? DEFAULT_COMPLETION_TIMEOUT_MS
    const queue =
      options.queue ??
      new AgentTaskQueue({
        rootDir: options.queueRootDir,
        // The lease must outlive the bounded wait, or recovery could reclaim a
        // run that is still being watched.
        limits: { leaseMs: Math.min(timeoutMs + 60_000, QUEUE_HARD_LIMITS.leaseMs) }
      })
    this.runQueue = new ScheduleRunQueue({
      queue,
      store: this.store,
      runtime: options.runtime ?? agentRuntime,
      subscribe: options.subscribe ?? subscribeTaskEvents,
      toast: this.toast,
      now: this.now,
      timeoutMs,
      log: this.log
    })
  }

  init(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = this.initialize().catch((error) => {
        /* A failed init must be retryable: clearing the memoized promise
         * lets the next init() try again instead of pinning this rejected
         * promise (and dead schedules) for the life of the process. */
        this.initPromise = null
        throw error
      })
    }
    return this.initPromise
  }

  private async initialize(): Promise<void> {
    if (this.initialized) return
    const records = this.store.listSchedules()
    for (const record of records) this.sync(record.id)
    // A crash can leave a run leased forever; reclaim it before anything new
    // is claimed. Idempotent and never acks.
    for (const record of records) {
      try {
        const report = await this.runQueue.recover(record.id)
        const touched =
          report.retriedLeases.length +
          report.failedLeases.length +
          report.completedTransfers.length +
          report.revertedTransfers.length
        if (touched > 0) {
          this.log(
            `[Scheduler] Recovered ${touched} queue entr${touched === 1 ? 'y' : 'ies'} for schedule “${record.title}”.`
          )
        }
      } catch (error) {
        this.log(`[Scheduler] Queue recovery failed for schedule ${record.id}.`, error)
      }
    }
    /* Only now — work done — is the scheduler initialized. Setting this
     * before the work (the old order) made a failed first init look
     * successful forever after. */
    this.initialized = true
  }

  sync(id: string): void {
    this.stop(id)
    const record = this.store.getSchedule(id)
    if (!record || !record.enabled) return
    if (!cron.validate(record.cron)) {
      this.toast('error', `Schedule “${record.title}” has an invalid cron expression.`)
      return
    }
    try {
      const job = cron.schedule(record.cron, () => {
        void this.trigger(id)
      })
      this.jobs.set(id, job)
    } catch (error) {
      this.toast('error', `Could not start schedule: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  stop(id: string): void {
    const job = this.jobs.get(id)
    if (job) {
      void job.stop()
      this.jobs.delete(id)
    }
  }

  remove(id: string): void {
    this.stop(id)
  }

  async runNow(id: string): Promise<ScheduleRecord> {
    const record = await this.trigger(id)
    if (!record) throw new Error('Schedule not found.')
    return record
  }

  /**
   * Start one run for a schedule.
   *
   * Returns once the task has been created and launched; the run itself is
   * settled in the background by the queue adapter (ack on success, nack on
   * error/timeout). A tick that arrives while the previous run still holds its
   * lease is refused instead of starting a second run.
   */
  private async trigger(id: string): Promise<ScheduleRecord | null> {
    const record = this.store.getSchedule(id)
    if (!record) return null
    try {
      const begun = await this.runQueue.begin(record)
      if (begun.started) this.observe(record, begun.handle)
      return this.store.getSchedule(id) ?? record
    } catch (error) {
      this.toast('error', `Scheduled task failed: ${error instanceof Error ? error.message : String(error)}`)
      return record
    }
  }

  /**
   * Create a schedule from natural chat language ("wake me at 9am
   * tomorrow to check the build"). Parses deterministically, dedupes
   * against live schedules with the same cron+prompt, registers the cron
   * job immediately. Returns the record + parsed intent, or null when the
   * text carries no schedulable intent.
   */
  async createFromText(
    text: string,
    opts: { folders?: string[]; permissionMode?: PermissionMode } = {}
  ): Promise<{ record: ScheduleRecord; intent: ScheduleIntent; existing: boolean } | null> {
    const intent = parseScheduleIntent(text)
    if (!intent) return null
    const duplicate = this.store
      .listSchedules()
      .find(
        (s) =>
          s.enabled &&
          s.cron === intent.cron &&
          normalizeSchedulePromptKey(s.prompt) === normalizeSchedulePromptKey(intent.prompt)
      )
    if (duplicate) return { record: duplicate, intent, existing: true }
    const record = await this.store.createSchedule({
      title: intent.title,
      prompt: intent.prompt,
      cron: intent.cron,
      oneShot: intent.oneShot,
      permissionMode: opts.permissionMode ?? 'auto',
      folders: opts.folders ?? []
    })
    this.sync(record.id)
    return { record, intent, existing: false }
  }

  /** Log the honest outcome; the queue item carries the durable record. */
  private observe(record: ScheduleRecord, handle: ScheduleRunHandle): void {
    void handle.completion
      .then(async (outcome) => {
        if (outcome.status === 'succeeded') {
          this.log(`[Scheduler] “${record.title}” finished (task ${outcome.taskId}).`)
        } else {
          this.log(`[Scheduler] “${record.title}” ${outcome.status}: ${outcome.error}`)
        }
        /* One-shot schedules disable themselves after their single firing —
         * a leftover cron for "tomorrow 9:00" must not silently become a
         * yearly event. */
        if (record.oneShot) {
          await this.store.updateSchedule(record.id, { enabled: false }).catch(() => undefined)
          this.stop(record.id)
        }
      })
      .catch((error) => {
        this.log(`[Scheduler] Could not settle the scheduled run for “${record.title}”.`, error)
      })
  }

  /** Direct headless execution invoked by Windows Task Scheduler CLI runner */
  async executeJobDirectly(id: string): Promise<ScheduleRecord | null> {
    const readiness = windowsTaskScheduler.checkSystemExecutionReadiness()
    if (readiness.reason) {
      console.log(`[Scheduler] Job ${id} readiness notice: ${readiness.reason}`)
    }
    return this.trigger(id)
  }

  shutdown(): void {
    for (const id of [...this.jobs.keys()]) this.stop(id)
  }
}

export const scheduler = new Scheduler()
