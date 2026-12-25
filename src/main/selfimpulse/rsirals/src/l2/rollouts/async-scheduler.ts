/**
 * Async rollout scheduler: bounded-concurrency execution of trajectory tasks
 * with AbortSignal propagation, per-trajectory timeouts and partial-trajectory
 * salvage (failed runs keep their prefix if it is still verifier-usable).
 */
import { RolloutTimeoutError } from '../errors.js';

export interface ScheduledTask<T> {
  readonly id: string;
  readonly run: (signal: AbortSignal) => Promise<T>;
  /** Salve a partial result when the task times out or aborts. */
  readonly salvage?: (error: unknown, elapsedMs: number) => T | undefined;
  readonly timeoutMs?: number;
}

export interface SchedulerResult<T> {
  readonly completed: Map<string, T>;
  readonly failed: Map<string, unknown>;
  readonly salvaged: Map<string, T>;
  aborted: boolean;
  abortReason?: string;
}

/** Race a promise against a timeout; rejects with RolloutTimeoutError. */
export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
  /** Invoked synchronously on expiry, before the rejection (e.g. abort the task signal). */
  onTimeout?: () => void,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => {
        try {
          onTimeout?.();
        } finally {
          reject(new RolloutTimeoutError(`timeout after ${timeoutMs}ms: ${label}`));
        }
      },
      timeoutMs,
    );
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Combined abort signal: fires when either source fires. */
export function linkAbortSignals(...signals: (AbortSignal | undefined)[]): AbortSignal {
  const live = signals.filter((s): s is AbortSignal => s !== undefined && !s.aborted);
  if (live.length === 0) {
    const anyAborted = signals.some((s) => s?.aborted);
    const controller = new AbortController();
    if (anyAborted) controller.abort();
    return controller.signal;
  }
  if (live.length === 1) return live[0];
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  for (const s of live) {
    s.addEventListener('abort', onAbort, { once: true });
  }
  return controller.signal;
}

/**
 * Runs scheduled tasks with a concurrency cap. Guarantees:
 *  - at most `maxConcurrency` tasks in flight,
 *  - every task gets a fresh linked abort signal,
 *  - on abort (campaign-level), remaining queued tasks never start,
 *  - timeouts/abort invoke the task's `salvage` hook for partial results.
 */
export class AsyncScheduler {
  constructor(private readonly maxConcurrency: number) {
    if (maxConcurrency < 1) throw new RangeError('maxConcurrency must be >= 1');
  }

  async run<T>(tasks: readonly ScheduledTask<T>[], signal?: AbortSignal): Promise<SchedulerResult<T>> {
    const result: SchedulerResult<T> = {
      completed: new Map(),
      failed: new Map(),
      salvaged: new Map(),
      aborted: false,
    };
    // Shared work queue: lanes pull monotonically increasing indices.
    // (Per-lane stride assignments leave gaps when tasks.length > laneCount.)
    let cursor = 0;
    const laneCount = Math.min(this.maxConcurrency, tasks.length);

    const onCampaignAbort = (reason?: string) => {
      result.aborted = true;
      result.abortReason = reason ?? 'aborted';
    };
    if (signal) {
      if (signal.aborted) onCampaignAbort();
      else signal.addEventListener('abort', () => onCampaignAbort(signal.reason), { once: true });
    }

    const worker = async (): Promise<void> => {
      // deterministic lane assignment: lane + laneCount * k
      for (;;) {
        if (result.aborted) return;
        const index = cursor++;
        if (index >= tasks.length) return;
        const task = tasks[index];
        const taskAbort = new AbortController();
        const taskSignal = linkAbortSignals(signal, taskAbort.signal);
        const startedAt = Date.now();
        try {
          const run = task.timeoutMs !== undefined
            ? withTimeout(
                task.run(taskSignal),
                task.timeoutMs,
                task.id,
                // A timed-out task must actually stop: otherwise it keeps
                // running (and spending) while the lane starts the next one,
                // silently exceeding maxConcurrency.
                () => taskAbort.abort(new RolloutTimeoutError(`timeout after ${task.timeoutMs}ms: ${task.id}`)),
              )
            : task.run(taskSignal);
          const value = await run;
          result.completed.set(task.id, value);
        } catch (err) {
          if (result.aborted || (err instanceof RolloutTimeoutError && task.salvage)) {
            const salvaged = task.salvage?.(err, Date.now() - startedAt);
            if (salvaged !== undefined) {
              result.salvaged.set(task.id, salvaged);
              continue;
            }
          }
          result.failed.set(task.id, err);
          if (err instanceof RolloutTimeoutError && !result.aborted) {
            // A per-trajectory timeout is not campaign-fatal; keep going.
            continue;
          }
        }
      }
    };

    await Promise.all(Array.from({ length: laneCount }, () => worker()));
    return result;
  }
}

/** Drain helper: collects successes+salvages preserving task order. */
export function collectOrdered<T>(
  tasks: readonly ScheduledTask<T>[],
  result: SchedulerResult<T>,
): (T | undefined)[] {
  return tasks.map((t) => result.completed.get(t.id) ?? result.salvaged.get(t.id));
}
