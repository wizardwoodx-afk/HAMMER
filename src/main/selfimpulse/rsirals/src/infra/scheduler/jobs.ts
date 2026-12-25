/**
 * Scheduler job definitions: the recurring work for each RSIRALS layer —
 * L1 periodic reflection/consolidation, L2 training windows, L3 distillation
 * jobs, L4 evolution cycles, and system maintenance — wired through leader
 * locking + run history so only one node executes any given job.
 */
import { CronScheduler, type CronJobHandle, type CronScheduleOptions } from './cron.js';
import { JobLockManager } from './locking.js';
import { RunHistory } from './history.js';

/** Handler for one job run. */
export type JobHandler = (ctx: JobRunContext) => Promise<Record<string, unknown> | void>;

export interface JobRunContext {
  job: string;
  fireAt: number;
  /** AbortSignal for cancellation (shutdown). */
  signal?: AbortSignal;
}

export interface JobDef {
  name: string;
  expression: string;
  handler: JobHandler;
  /** Lock TTL (default 10 min). */
  lockTtlMs?: number;
  /** Skip the run when the last success is fresher than this. */
  minIntervalMs?: number;
  /** Cron error handler. */
  onError?: (error: unknown) => void;
}

/** Well-known job names (composition-root defaults). */
export const SCHEDULED_JOBS = {
  l1Reflection: 'l1.periodic-reflection',
  l1Consolidation: 'l1.memory-consolidation',
  l2TrainingWindow: 'l2.training-window',
  l2Checkpoint: 'l2.checkpoint',
  l3Distillation: 'l3.distill-jobs',
  l4EvolutionCycle: 'l4.evolution-cycle',
  maintenanceBackup: 'maintenance.snapshot',
  maintenanceErasure: 'maintenance.expire-approvals',
} as const;

/** Default cron expressions (UTC). */
export const DEFAULT_EXPRESSIONS: Record<keyof typeof SCHEDULED_JOBS, string> = {
  l1Reflection: '*/30 * * * *', // every 30 minutes
  l1Consolidation: '5 3 * * *', // nightly 03:05
  l2TrainingWindow: '0 * * * *', // hourly training window
  l2Checkpoint: '45 */4 * * *', // every 4 hours
  l3Distillation: '0 2 * * *', // nightly 02:00
  l4EvolutionCycle: '0 4 * * 0', // weekly Sunday 04:00
  maintenanceBackup: '15 1 * * *', // nightly 01:15
  maintenanceErasure: '*/15 * * * *', // every 15 minutes
};

export interface SchedulerServiceOptions {
  scheduler: CronScheduler;
  locks: JobLockManager;
  history: RunHistory;
  /** Abort on shutdown. */
  signal?: AbortSignal;
  owner?: string;
}

export interface ScheduledJobSummary {
  job: string;
  expression: string;
  handle: CronJobHandle;
}

/**
 * SchedulerService: registers job definitions with the CronScheduler, wraps
 * every run in leader-lock acquisition + run-history recording + min-interval
 * skipping, and supports graceful shutdown (stop all cron loops).
 */
export class SchedulerService {
  private readonly scheduled = new Map<string, ScheduledJobSummary>();
  private running = new Set<string>();

  constructor(private readonly opts: SchedulerServiceOptions) {}

  /** Register and start one job. Re-registering replaces the schedule. */
  add(def: JobDef): ScheduledJobSummary {
    this.remove(def.name);
    const options: CronScheduleOptions = {
      name: def.name,
      expression: def.expression,
      signal: this.opts.signal,
      onError: def.onError,
      onTick: async (fireAt) => {
        await this.runJob(def, fireAt);
      },
    };
    const handle = this.opts.scheduler.schedule(options);
    const summary: ScheduledJobSummary = { job: def.name, expression: def.expression, handle };
    this.scheduled.set(def.name, summary);
    return summary;
  }

  /** Remove a scheduled job. */
  remove(name: string): void {
    const existing = this.scheduled.get(name);
    if (existing) {
      existing.handle.stop();
      this.scheduled.delete(name);
    }
  }

  /** Execute a job now (lock + history aware). Used by tests + manual runs. */
  async runJob(def: JobDef, fireAt = Date.now()): Promise<{ status: 'success' | 'failure' | 'skipped' | 'locked'; record?: unknown }> {
    if (this.running.has(def.name)) return { status: 'skipped' };
    this.running.add(def.name);
    try {
      // Skip when a recent success covers the interval
      if (def.minIntervalMs) {
        const last = await this.opts.history.lastSuccess(def.name);
        if (last && fireAt - last.finishedAt < def.minIntervalMs) {
          await this.opts.history.record({ job: def.name, status: 'skipped', startedAt: fireAt, summary: { reason: 'fresh' } });
          return { status: 'skipped' };
        }
      }
      const started = fireAt;
      const result = await this.opts.locks.withLock(`job:${def.name}`, def.lockTtlMs ?? 600_000, async (lock) => {
        try {
          const summary = await def.handler({ job: def.name, fireAt, signal: this.opts.signal });
          const record = await this.opts.history.record({
            job: def.name,
            status: 'success',
            startedAt: started,
            summary: (summary ?? {}) as Record<string, unknown>,
            owner: this.opts.owner,
          });
          void lock;
          return { status: 'success' as const, record };
        } catch (e) {
          const record = await this.opts.history.record({
            job: def.name,
            status: 'failure',
            startedAt: started,
            error: e instanceof Error ? e.message : String(e),
            owner: this.opts.owner,
          });
          return { status: 'failure' as const, record };
        }
      });
      return result ?? { status: 'locked' };
    } finally {
      this.running.delete(def.name);
    }
  }

  /** Register the default RSIRALS job set. */
  addDefaults(handlers: Partial<Record<keyof typeof SCHEDULED_JOBS, JobHandler>>): ScheduledJobSummary[] {
    const out: ScheduledJobSummary[] = [];
    for (const key of Object.keys(SCHEDULED_JOBS) as Array<keyof typeof SCHEDULED_JOBS>) {
      const handler = handlers[key];
      if (!handler) continue;
      out.push(
        this.add({
          name: SCHEDULED_JOBS[key],
          expression: DEFAULT_EXPRESSIONS[key],
          handler,
        }),
      );
    }
    return out;
  }

  scheduledJobs(): ScheduledJobSummary[] {
    return [...this.scheduled.values()];
  }

  /** Stop everything (graceful shutdown). */
  shutdown(): void {
    this.opts.scheduler.stopAll();
    for (const name of [...this.scheduled.keys()]) this.scheduled.delete(name);
  }
}
