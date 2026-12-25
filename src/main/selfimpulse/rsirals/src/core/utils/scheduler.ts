/**
 * Drift-correcting interval scheduler for periodic jobs (reflection passes,
 * sweeps, checkpointing). Runs a job every `intervalMs`, measuring drift so
 * the average period stays accurate even when jobs take non-trivial time.
 * All async jobs are cancellable via AbortSignal.
 */
import { getClock, type Clock } from './clock.js';
import { CancelledError } from '../errors/index.js';

/** Scheduled job descriptor. */
export interface ScheduledJobOptions {
  /** Target period between job starts, ms. */
  intervalMs: number;
  /** Run immediately on start() (default false). */
  runOnStart?: boolean;
  /** Jitter: random fraction of interval added to each period (default 0). */
  jitterFraction?: number;
  /** Injectable clock. */
  clock?: Clock;
  /** Max consecutive failures before the job stops (default Infinity). */
  maxConsecutiveFailures?: number;
}

/** Status of a scheduled job. */
export interface ScheduledJobStatus {
  runs: number;
  failures: number;
  consecutiveFailures: number;
  lastDurationMs: number | null;
  lastError: string | null;
  running: boolean;
  nextRunInMs: number | null;
}

/**
 * One drift-correcting periodic job. Not cron — for cron-style schedules use
 * infra/scheduler with node-cron; this covers fixed-interval loops.
 */
export class IntervalJob {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private stopped = false;
  private controller: AbortController | null = null;
  private runs = 0;
  private failures = 0;
  private consecutiveFailures = 0;
  private lastDurationMs: number | null = null;
  private lastError: string | null = null;
  private nextAt: number | null = null;
  private readonly clock: Clock;
  private readonly jitter: number;
  private readonly maxConsecutiveFailures: number;

  constructor(
    private readonly name: string,
    private readonly opts: ScheduledJobOptions,
    private readonly fn: (signal: AbortSignal) => Promise<void>,
  ) {
    this.clock = opts.clock ?? getClock();
    this.jitter = opts.jitterFraction ?? 0;
    this.maxConsecutiveFailures = opts.maxConsecutiveFailures ?? Number.POSITIVE_INFINITY;
  }

  /** Start the loop. Idempotent. */
  start(): void {
    if (this.stopped || this.timer) return;
    this.stopped = false;
    if (this.opts.runOnStart) {
      // run immediately, then schedule the loop
      void this.runOnce().finally(() => {
        if (!this.stopped) this.scheduleNext();
      });
      return;
    }
    this.scheduleNext();
  }

  private scheduleNext(): void {
    if (this.stopped) return;
    const base = this.opts.intervalMs;
    const jitter = this.jitter > 0 ? Math.random() * base * this.jitter : 0;
    this.nextAt = this.clock.now() + base + jitter;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.runOnce().finally(() => {
        if (!this.stopped) this.scheduleNext();
      });
    }, base + jitter);
  }

  /** Execute one iteration now (drift-aware: the loop reschedules after). */
  async runOnce(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.controller = new AbortController();
    const startedAt = this.clock.monotonic();
    try {
      await this.fn(this.controller.signal);
      this.runs++;
      this.consecutiveFailures = 0;
      this.lastError = null;
    } catch (e) {
      this.failures++;
      this.consecutiveFailures++;
      this.lastError = e instanceof Error ? e.message : String(e);
      if (e instanceof CancelledError || (e instanceof Error && e.name === 'AbortError')) {
        // cancellation is not a failure
        this.failures--;
        this.consecutiveFailures = 0;
      }
      if (this.consecutiveFailures >= this.maxConsecutiveFailures) this.stop();
    } finally {
      this.lastDurationMs = this.clock.monotonic() - startedAt;
      this.running = false;
      this.controller = null;
      this.nextAt = null;
    }
  }

  /** Stop the loop and cancel an in-flight run. Idempotent. */
  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.controller?.abort(new CancelledError(`job '${this.name}' stopped`));
    this.nextAt = null;
  }

  /** Whether the loop is stopped. */
  get isStopped(): boolean {
    return this.stopped;
  }

  /** Current status snapshot. */
  status(): ScheduledJobStatus {
    return {
      runs: this.runs,
      failures: this.failures,
      consecutiveFailures: this.consecutiveFailures,
      lastDurationMs: this.lastDurationMs,
      lastError: this.lastError,
      running: this.running,
      nextRunInMs: this.nextAt === null ? null : Math.max(0, this.nextAt - this.clock.now()),
    };
  }
}
