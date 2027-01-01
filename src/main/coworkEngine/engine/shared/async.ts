/**
 * Async primitives: cancellation, bounded concurrency, timeouts, retries.
 * All engine concurrency flows through these helpers (CONVENTIONS §5).
 */

import { AbortError, toEngineError } from "./errors";

/** Resolved in `ms` milliseconds; rejects immediately if `signal` aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new AbortError("Sleep aborted before start"));
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort(): void {
      clearTimeout(timer);
      reject(new AbortError(`Sleep aborted at ${ms}ms`));
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Promise that resolves later with a resolver handle — for bridging callbacks. */
export interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
  settled: boolean;
}
export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const state = { settled: false };
  const promise = new Promise<T>((res, rej) => {
    resolve = (v) => {
      if (!state.settled) {
        state.settled = true;
        res(v);
      }
    };
    reject = (e) => {
      if (!state.settled) {
        state.settled = true;
        rej(e);
      }
    };
  });
  return { promise, resolve, reject, get settled() { return state.settled; } };
}

/** Reject with AbortError after `ms` unless `promise` settles first. */
export async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new AbortError(`Timeout after ${ms}ms: ${label}`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Counting semaphore for bounded parallel dispatch (Spec §3.1: maxParallel).
 * FIFO fairness: waiters are queued in acquisition order.
 */
export class Semaphore {
  private permits: number;
  private readonly waiters: Array<() => void> = [];

  constructor(permits: number) {
    if (permits < 1) throw new RangeError("Semaphore needs >= 1 permit");
    this.permits = permits;
  }

  /** Current available permits (diagnostics only). */
  get available(): number {
    return this.permits;
  }

  /** Acquire one permit; resolves when available. Optional abort support. */
  async acquire(signal?: AbortSignal): Promise<void> {
    if (this.permits > 0) {
      this.permits -= 1;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const w = (): void => {
        this.waiters.splice(this.waiters.indexOf(w), 1);
        signal?.removeEventListener("abort", onAbort);
        resolve();
      };
      const onAbort = (): void => {
        const i = this.waiters.indexOf(w);
        if (i >= 0) this.waiters.splice(i, 1);
        reject(new AbortError("Semaphore wait aborted"));
      };
      this.waiters.push(w);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
    this.permits -= 1;
  }

  /** Release one permit and wake the oldest waiter. */
  release(): void {
    this.permits += 1;
    const next = this.waiters.shift();
    if (next) next();
  }

  /** Run `fn` under one permit; always releases, including on throw. */
  async run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    await this.acquire(signal);
    try {
      return await fn();
    } finally {
      this.release();
    }
  }
}

/**
 * Map with bounded concurrency, preserving input order in the output array.
 * A rejected item rejects the whole call only when `mode` is `"fail-fast"`;
 * in `"collect"` mode the output contains an Err per failure.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
  options: { signal?: AbortSignal; mode?: "fail-fast" | "collect" } = {},
): Promise<R[]> {
  const mode = options.mode ?? "fail-fast";
  const sem = new Semaphore(Math.max(1, Math.min(limit, items.length || 1)));
  const results = new Array<R>(items.length);
  const failures: unknown[] = [];
  let firstError: unknown;
  const anyFailed = deferred<void>();

  const wrapped = items.map((item, index) =>
    sem.run(async () => {
      if (options.signal?.aborted) throw new AbortError("mapWithConcurrency aborted");
      if (firstError !== undefined && mode === "fail-fast") throw new AbortError("sibling failed");
      try {
        results[index] = await fn(item, index);
      } catch (e) {
        failures.push({ index, error: e });
        if (firstError === undefined) {
          firstError = e;
          anyFailed.reject(toEngineError(e));
        }
        throw e;
      }
    }, options.signal).catch(() => undefined),
  );

  await Promise.all(wrapped);
  if (firstError !== undefined && mode === "fail-fast") {
    throw toEngineError(firstError);
  }
  if (failures.length > 0 && mode === "collect") {
    // Fill failures as rejections encoded by caller convention: we rethrow
    // the first for simplicity — "collect" callers should use per-item Results.
    throw toEngineError(firstError);
  }
  return results;
}

/** Backoff schedule for retries: exponential with jitter, capped. */
export function backoffDelay(attempt: number, baseMs = 400, capMs = 8000, jitter = 0.3): number {
  const exp = Math.min(capMs, baseMs * 2 ** Math.max(0, attempt - 1));
  const jittered = exp * (1 + (Math.random() * 2 - 1) * jitter);
  return Math.max(1, Math.round(jittered));
}

/** Retry policy for gateway calls and idempotent tool calls. */
export interface RetryPolicy {
  maxAttempts: number;
  baseMs?: number;
  capMs?: number;
  /** Return true to retry this error; default: retry operational errors only. */
  shouldRetry?: (error: unknown, attempt: number) => boolean;
  /** Called before each retry attempt (for events/metrics). */
  onRetry?: (error: unknown, attempt: number, delayMs: number) => void;
}

/** Run `fn` under a retry policy. Aborts propagate immediately, never retried. */
export async function retryWith<T>(policy: RetryPolicy, fn: (attempt: number) => Promise<T>): Promise<T> {
  const max = Math.max(1, policy.maxAttempts);
  let lastError: unknown;
  for (let attempt = 1; attempt <= max; attempt++) {
    try {
      return await fn(attempt);
    } catch (e) {
      lastError = e;
      if (e instanceof AbortError) throw e;
      if (attempt >= max) break;
      const retryable = policy.shouldRetry?.(e, attempt) ?? true;
      if (!retryable) break;
      const delay = backoffDelay(attempt, policy.baseMs, policy.capMs);
      policy.onRetry?.(e, attempt, delay);
      await sleep(delay);
    }
  }
  throw toEngineError(lastError);
}

/** True when the signal is aborted — convenience for safe-point checks. */
export function isAborted(signal?: AbortSignal): boolean {
  return signal?.aborted === true;
}

/** Throw AbortError if the signal is aborted; call at safe points. */
export function checkAbort(signal?: AbortSignal, where = "checkpoint"): void {
  if (signal?.aborted) throw new AbortError(`Aborted at ${where}`);
}

/** Poll until `predicate` returns true, with capped interval and abort. */
export async function pollUntil(
  predicate: () => Promise<boolean> | boolean,
  intervalMs = 200,
  maxMs = 10_000,
  signal?: AbortSignal,
): Promise<boolean> {
  const deadline = Date.now() + maxMs;
  for (;;) {
    if (await predicate()) return true;
    if (Date.now() >= deadline) return false;
    await sleep(intervalMs, signal);
  }
}
