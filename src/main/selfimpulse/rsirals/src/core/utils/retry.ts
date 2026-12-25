/**
 * Retry with exponential backoff + full jitter.
 * Decorates model-client and store calls; honors AbortSignal and a
 * `retryable` predicate so non-transient failures fail fast.
 */

export interface RetryOptions {
  /** Max attempts including the first (default 5). */
  attempts?: number;
  /** Base delay in ms (default 100). */
  baseDelayMs?: number;
  /** Max delay in ms (default 30_000). */
  maxDelayMs?: number;
  /** Multiplier (default 2). */
  factor?: number;
  /** Jitter strategy (default 'full'). */
  jitter?: 'full' | 'equal' | 'none';
  /** Return true if this error is worth retrying. */
  retryable?: (err: unknown) => boolean;
  /** Invoked before each wait with attempt number and delay. */
  onRetry?: (info: { attempt: number; delayMs: number; error: unknown }) => void;
  /** Cancellation. */
  signal?: AbortSignal;
  /** Time source + sleeper, injectable for tests (defaults to real timers). */
  clock?: { now(): number; sleep(ms: number, signal?: AbortSignal): Promise<void> };
  /** Random source, injectable for deterministic tests. */
  random?: () => number;
}

export class RetryExhaustedError extends Error {
  readonly attempts: number;
  readonly lastError: unknown;
  constructor(attempts: number, lastError: unknown) {
    super(`retry exhausted after ${attempts} attempts: ${describe(lastError)}`);
    this.name = 'RetryExhaustedError';
    this.attempts = attempts;
    this.lastError = lastError;
  }
}

function describe(e: unknown): string {
  if (e instanceof Error) return `${e.name}: ${e.message}`;
  return String(e);
}

function isAbort(e: unknown): boolean {
  return e instanceof Error && e.name === 'AbortError';
}

/**
 * Run `fn`, retrying per `opts`. Throws the last error when retries are
 * exhausted or the error is deemed non-retryable.
 */
export async function retry<T>(fn: (attempt: number) => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const attempts = opts.attempts ?? 5;
  const base = opts.baseDelayMs ?? 100;
  const max = opts.maxDelayMs ?? 30_000;
  const factor = opts.factor ?? 2;
  const jitter = opts.jitter ?? 'full';
  const rand = opts.random ?? Math.random;
  const clock = opts.clock;
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (opts.signal?.aborted) throw opts.signal.reason ?? new DOMException('Aborted', 'AbortError');
    try {
      return await fn(attempt);
    } catch (err) {
      lastError = err;
      if (isAbort(err)) throw err;
      if (attempt === attempts) break;
      if (opts.retryable && !opts.retryable(err)) throw err;
      const raw = Math.min(max, base * Math.pow(factor, attempt - 1));
      const delay =
        jitter === 'none' ? raw : jitter === 'equal' ? raw / 2 + (rand() * raw) / 2 : rand() * raw;
      opts.onRetry?.({ attempt, delayMs: delay, error: err });
      if (clock) {
        await clock.sleep(delay, opts.signal);
      } else {
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, delay);
          opts.signal?.addEventListener('abort', () => {
            clearTimeout(t);
            reject(opts.signal!.reason ?? new DOMException('Aborted', 'AbortError'));
          }, { once: true });
        });
      }
    }
  }
  throw new RetryExhaustedError(attempts, lastError);
}
