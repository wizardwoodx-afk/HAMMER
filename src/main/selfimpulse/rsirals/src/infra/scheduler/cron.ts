/**
 * Cron expression parser + node-cron-compatible scheduler with injectable
 * clock (FakeClock-driven in tests). Standard 5-field expressions:
 * minute hour day-of-month month day-of-week; supports star, step, range,
 * list syntax and month/day names. DST-naive (UTC arithmetic).
 */
import type { Clock } from '../../core/utils/index.js';

export interface CronFields {
  minute: Set<number>;
  hour: Set<number>;
  dayOfMonth: Set<number>;
  month: Set<number>;
  dayOfWeek: Set<number>;
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const DOWS: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

/** Parse one field into a set of values. */
function parseField(field: string, min: number, max: number, names?: Record<string, number>): Set<number> {
  const values = new Set<number>();
  for (const part of field.split(',')) {
    const [rangePart, stepPart] = part.split('/');
    const step = stepPart ? parseInt(stepPart, 10) : 1;
    if (!Number.isFinite(step) || step <= 0) throw new Error(`invalid step in cron field '${field}'`);
    let start: number;
    let end: number;
    if (rangePart === '*') {
      start = min;
      end = max;
    } else if (rangePart.includes('-')) {
      const [a, b] = rangePart.split('-').map((s) => normalize(s, names));
      start = a;
      end = b;
    } else {
      start = normalize(rangePart, names);
      end = stepPart ? max : start; // single value; with step extends to max
    }
    if (start < min || end > max || start > end) {
      throw new Error(`cron field '${field}' out of range [${min},${max}]`);
    }
    for (let v = start; v <= end; v += step) values.add(v === 7 && max === 6 ? 0 : v);
  }
  if (values.size === 0) throw new Error(`empty cron field '${field}'`);
  return values;
}

function normalize(s: string, names?: Record<string, number>): number {
  const lower = s.toLowerCase();
  if (names && lower in names) return names[lower]!;
  const n = parseInt(s, 10);
  if (!Number.isFinite(n)) throw new Error(`invalid cron token '${s}'`);
  return n;
}

/** Validate + parse a 5-field cron expression. */
export function parseCron(expr: string): CronFields {
  const parts = expr.trim().toLowerCase().split(/\s+/);
  if (parts.length !== 5) throw new Error(`cron expression must have 5 fields: '${expr}'`);
  return {
    minute: parseField(parts[0]!, 0, 59),
    hour: parseField(parts[1]!, 0, 23),
    dayOfMonth: parseField(parts[2]!, 1, 31),
    month: parseField(parts[3]!, 1, 12, MONTHS),
    dayOfWeek: parseField(parts[4]!, 0, 6, DOWS),
  };
}

/** Validate an expression (returns error message or null). */
export function validateCron(expr: string): string | null {
  try {
    parseCron(expr);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

function matches(fields: CronFields, d: Date): boolean {
  return (
    fields.minute.has(d.getUTCMinutes()) &&
    fields.hour.has(d.getUTCHours()) &&
    fields.month.has(d.getUTCMonth() + 1) &&
    fields.dayOfMonth.has(d.getUTCDate()) &&
    fields.dayOfWeek.has(d.getUTCDay())
  );
}

/** Next matching minute strictly after `after` (UTC minute granularity). */
export function nextFire(fields: CronFields, after: number, limitMinutes = 366 * 24 * 60): number | null {
  const d = new Date(Math.floor(after / 60_000) * 60_000 + 60_000);
  for (let i = 0; i < limitMinutes; i++) {
    if (matches(fields, d)) return d.getTime();
    d.setUTCMinutes(d.getUTCMinutes() + 1);
  }
  return null;
}

export interface CronJobHandle {
  stop(): void;
  /** Expression the job runs on. */
  readonly expression: string;
}

export interface CronScheduleOptions {
  expression: string;
  /** Callback invoked at each fire. */
  onTick: (fireAt: number) => void | Promise<void>;
  /** Job name (used in run history). */
  name: string;
  /** Optional AbortSignal for cancellation. */
  signal?: AbortSignal;
  /** Catch handler errors instead of crashing the loop. */
  onError?: (error: unknown) => void;
}

/**
 * CronScheduler: node-cron-compatible API (`schedule`) with injectable clock.
 * The scheduler loop sleeps until the next fire minute; with FakeClock,
 * tests call `advance()` to drive firing deterministically.
 */
export class CronScheduler {
  private readonly jobs: Array<{ options: CronScheduleOptions; fields: CronFields; stopped: boolean; running: Promise<void> }> = [];

  constructor(private readonly clock: Clock) {}

  /** Schedule a job; returns a handle to stop it. */
  schedule(options: CronScheduleOptions): CronJobHandle {
    const fields = parseCron(options.expression);
    const job = { options, fields, stopped: false, running: Promise.resolve() };
    this.jobs.push(job);
    job.running = this.loop(job);
    return {
      expression: options.expression,
      stop: () => {
        job.stopped = true;
      },
    };
  }

  private async loop(job: { options: CronScheduleOptions; fields: CronFields; stopped: boolean; running: Promise<void> }): Promise<void> {
    while (!job.stopped && !job.options.signal?.aborted) {
      const now = this.clock.now();
      const next = nextFire(job.fields, now);
      if (next === null) return;
      const waitMs = Math.max(0, next - now);
      try {
        await this.clock.sleep(waitMs, job.options.signal);
      } catch {
        return; // aborted
      }
      if (job.stopped) return;
      // catch-up: fire every overdue minute (single big `advance` in tests
      // drives all intermediate ticks without further clock wakes)
      let fireAt: number | null = next;
      for (;;) {
        const t = this.clock.now();
        if (fireAt === null || fireAt > t || job.stopped) break;
        try {
          await job.options.onTick(fireAt);
        } catch (e) {
          if (job.options.onError) job.options.onError(e);
          else if (e instanceof Error) console.error(`[cron:${job.options.name}]`, e.message);
        }
        fireAt = nextFire(job.fields, fireAt);
      }
    }
  }

  /** Wait until all current loops settle (stopped jobs only). */
  async idle(): Promise<void> {
    await Promise.all(this.jobs.map((j) => j.running));
  }

  /** Stop all jobs. */
  stopAll(): void {
    for (const j of this.jobs) j.stopped = true;
  }

  /** Scheduled job names. */
  jobNames(): string[] {
    return this.jobs.map((j) => j.options.name);
  }
}
