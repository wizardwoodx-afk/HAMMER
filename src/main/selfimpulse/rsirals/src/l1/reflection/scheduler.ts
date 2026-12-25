/**
 * ReflectionScheduler — periodic reflection trigger (node-cron per
 * CONVENTIONS) plus threshold triggers (every N episodes, failure streaks).
 * Fires callbacks through the L1 engine rather than reaching into stores.
 */
import cron, { type ScheduledTask } from 'node-cron';
import { SchedulerFailureError } from '../errors.js';
import { nowIso } from '../utils.js';

export type ScheduleSpec =
  | { kind: 'cron'; expression: string }
  | { kind: 'interval'; ms: number }
  | { kind: 'every-episodes'; count: number }
  | { kind: 'failure-streak'; length: number };

export interface SchedulerConfig {
  schedules: ScheduleSpec[];
  /** Max consecutive failures before the streak schedule fires. */
  maxFailureStreak?: number;
  /** Prevent re-entry while a reflection run is in flight. */
  debounceMs?: number;
}

export const DEFAULT_SCHEDULER_CONFIG: SchedulerConfig = {
  schedules: [{ kind: 'every-episodes', count: 10 }],
  maxFailureStreak: 3,
  debounceMs: 1000,
};

/** Events the scheduler emits to its owner. */
export interface SchedulerEvents {
  /** Fired by cron/interval schedules. */
  onTick?: (source: 'cron' | 'interval', signal: AbortSignal) => Promise<void> | void;
  /** Fired after N new episodes completed. */
  onEpisodeThreshold?: (episodeCount: number, signal: AbortSignal) => Promise<void> | void;
  /** Fired when a failure streak reaches the configured length. */
  onFailureStreak?: (streak: number, signal: AbortSignal) => Promise<void> | void;
}

/**
 * ReflectionScheduler: external trigger source. Owns cron/interval timers and
 * episode counters; the engine supplies async handlers. All handles cancelable
 * via stop().
 */
export class ReflectionScheduler {
  private tasks: ScheduledTask[] = [];
  private intervalHandles: NodeJS.Timeout[] = [];
  private readonly ac = new AbortController();
  private episodeCount = 0;
  private failureStreak = 0;
  private lastFireAt = 0;
  private readonly config: SchedulerConfig;
  private running = false;

  constructor(config: Partial<SchedulerConfig> = {}, private readonly events: SchedulerEvents = {}) {
    this.config = {
      ...DEFAULT_SCHEDULER_CONFIG,
      ...config,
      schedules: config.schedules ?? DEFAULT_SCHEDULER_CONFIG.schedules,
    };
  }

  /** Start all time-based schedules; validates cron expressions eagerly. */
  start(): void {
    if (this.running) return;
    this.running = true;
    for (const spec of this.config.schedules) {
      if (spec.kind === 'cron') {
        if (!cron.validate(spec.expression)) {
          throw new SchedulerFailureError(`invalid cron expression '${spec.expression}'`);
        }
        const task = cron.schedule(spec.expression, () => {
          this.fireDebounced(() => this.events.onTick?.('cron', this.ac.signal));
        });
        this.tasks.push(task);
      } else if (spec.kind === 'interval') {
        const handle = setInterval(() => {
          this.fireDebounced(() => this.events.onTick?.('interval', this.ac.signal));
        }, spec.ms);
        if (typeof handle.unref === 'function') handle.unref();
        this.intervalHandles.push(handle);
      }
      // 'every-episodes' / 'failure-streak' are event-driven, not time-based.
    }
  }

  /** Stop all timers and abort in-flight callbacks. */
  stop(): void {
    this.running = false;
    for (const t of this.tasks) t.stop();
    this.tasks = [];
    for (const h of this.intervalHandles) clearInterval(h);
    this.intervalHandles = [];
    this.ac.abort();
  }

  get isRunning(): boolean {
    return this.running;
  }

  /** Call after each episode completes (from the L1 engine). */
  onEpisodeCompleted(outcome: 'success' | 'failure' | 'partial'): void {
    if (!this.running) return;
    this.episodeCount++;
    if (outcome === 'failure') {
      this.failureStreak++;
      const threshold = this.config.maxFailureStreak ?? DEFAULT_SCHEDULER_CONFIG.maxFailureStreak!;
      for (const spec of this.config.schedules) {
        if (spec.kind === 'failure-streak' && this.failureStreak >= Math.min(spec.length, threshold)) {
          this.failureStreak = 0;
          void this.fireDebounced(async () => this.events.onFailureStreak?.(spec.length, this.ac.signal));
        }
      }
    } else {
      this.failureStreak = 0;
    }
    for (const spec of this.config.schedules) {
      if (spec.kind === 'every-episodes' && this.episodeCount % spec.count === 0) {
        void this.fireDebounced(async () => this.events.onEpisodeThreshold?.(this.episodeCount, this.ac.signal));
      }
    }
  }

  /** Force-run a tick now (manual triggers). */
  async tickNow(): Promise<void> {
    await this.fireDebounced(async () => this.events.onTick?.('cron', this.ac.signal));
  }

  private async fireDebounced(fn: () => Promise<void> | void): Promise<void> {
    const debounce = this.config.debounceMs ?? DEFAULT_SCHEDULER_CONFIG.debounceMs!;
    const now = Date.now();
    if (now - this.lastFireAt < debounce) return;
    this.lastFireAt = now;
    try {
      await fn();
    } catch {
      // Scheduling must never crash the host; handlers report their own errors.
    }
  }

  /** Diagnostic snapshot. */
  status(): { running: boolean; episodeCount: number; failureStreak: number; lastFireAt: string | null } {
    return {
      running: this.running,
      episodeCount: this.episodeCount,
      failureStreak: this.failureStreak,
      lastFireAt: this.lastFireAt ? new Date(this.lastFireAt).toISOString() : null,
    };
  }
}

/** Reset helper for tests. */
export function makeScheduler(config: SchedulerConfig, events: SchedulerEvents): ReflectionScheduler {
  return new ReflectionScheduler(config, events);
}

/** Default scheduling presets shipped with L1. */
export const SCHEDULE_PRESETS = {
  /** Reflect after every 10 episodes plus on 3-failure streaks. */
  conservative: [{ kind: 'every-episodes', count: 10 }, { kind: 'failure-streak', length: 3 }] as ScheduleSpec[],
  /** Aggressive: cron every 15 minutes + every 5 episodes. */
  aggressive: [{ kind: 'cron', expression: '*/15 * * * *' }, { kind: 'every-episodes', count: 5 }] as ScheduleSpec[],
  /** Interval-based: every hour. */
  hourly: [{ kind: 'interval', ms: 3_600_000 }] as ScheduleSpec[],
};

/** Timestamp helper for scheduler logs. */
export const schedulerNow = (): string => nowIso();
