/**
 * Retry policy with exponential backoff + full jitter for transient model /
 * tool failures inside rollouts (AWS "Exponential Backoff and Jitter" pattern;
 * matches provider 429/5xx semantics). AbortSignal-aware, per-attempt timeout,
 * and a retryable-error classifier shared by RolloutEngine and VerifierRunner.
 */
import { RolloutError, RolloutTimeoutError } from '../errors.js';

export interface RetryPolicyConfig {
  readonly maxAttempts: number;
  /** Base backoff delay in ms (attempt n waits ≈ base · 2^(n-1) × jitter). */
  readonly baseDelayMs: number;
  /** Backoff cap in ms. */
  readonly maxDelayMs: number;
  /** Per-attempt timeout in ms (0 = no per-attempt timeout). */
  readonly attemptTimeoutMs: number;
  /** Injected rng for jitter (deterministic under seeded rollouts). */
  readonly rng?: () => number;
}

export const DEFAULT_RETRY_POLICY_CONFIG: RetryPolicyConfig = {
  maxAttempts: 3,
  baseDelayMs: 500,
  maxDelayMs: 30_000,
  attemptTimeoutMs: 60_000,
};

/** Error shapes considered transient (provider 429/5xx, socket resets, timeouts). */
export function isRetryableError(err: unknown): boolean {
  if (err instanceof RolloutTimeoutError) return true;
  if (err instanceof RolloutError) return false;
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    if (/\b429\b|rate.?limit|too many requests/.test(msg)) return true;
    if (/\b5\d\d\b|internal server|bad gateway|service unavailable|gateway timeout/.test(msg)) return true;
    if (/econnreset|econnrefused|etimedout|socket hang up|fetch failed|network/.test(msg)) return true;
    if (/\baborted\b|\btimeout\b/.test(msg)) return true;
  }
  return false;
}

/** Full jitter: uniform in [0, min(cap, base·2^(attempt-1))] (Amazon 2015). */
export function backoffDelay(config: Partial<RetryPolicyConfig>, attempt: number): number {
  const cfg = { ...DEFAULT_RETRY_POLICY_CONFIG, ...config };
  const exponential = Math.min(cfg.maxDelayMs, cfg.baseDelayMs * 2 ** (attempt - 1));
  const rng = cfg.rng ?? Math.random;
  return Math.floor(rng() * exponential);
}

function withTimeout<T>(p: Promise<T>, timeoutMs: number, signal: AbortSignal | undefined, attempt: number): Promise<T> {
  if (timeoutMs <= 0) return p;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new RolloutTimeoutError(`attempt ${attempt} timed out after ${timeoutMs}ms`)), timeoutMs);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new RolloutError('retry attempt aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    p.then(
      (v) => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); resolve(v); },
      (e) => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); reject(e); },
    );
  });
}

export interface RetryOutcome<T> {
  readonly value?: T;
  readonly attempts: number;
  /** Present when every attempt failed. */
  readonly lastError?: unknown;
  readonly delaysMs: readonly number[];
}

/**
 * Runs `fn` up to maxAttempts with jittered backoff. Returns the value or a
 * structured failure (never throws for non-abort errors) so rollout loops can
 * mark a trajectory 'model-error' and continue the group.
 */
export async function runWithRetry<T>(
  fn: (attempt: number) => Promise<T>,
  config: Partial<RetryPolicyConfig> = {},
  signal?: AbortSignal,
): Promise<RetryOutcome<T>> {
  const cfg = { ...DEFAULT_RETRY_POLICY_CONFIG, ...config };
  if (cfg.maxAttempts < 1) throw new RolloutError('RetryPolicy requires maxAttempts ≥ 1');
  const delays: number[] = [];
  let lastError: unknown;
  for (let attempt = 1; attempt <= cfg.maxAttempts; attempt += 1) {
    if (signal?.aborted) return { attempts: attempt - 1, lastError: new RolloutError('aborted before attempt'), delaysMs: delays };
    try {
      const value = await withTimeout(fn(attempt), cfg.attemptTimeoutMs, signal, attempt);
      return { value, attempts: attempt, delaysMs: delays };
    } catch (err) {
      lastError = err;
      if (signal?.aborted) throw new RolloutError('aborted during retry');
      if (!isRetryableError(err) || attempt === cfg.maxAttempts) {
        return { attempts: attempt, lastError, delaysMs: delays };
      }
      const delay = backoffDelay(cfg, attempt);
      delays.push(delay);
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, delay);
        const onAbort = (): void => { clearTimeout(timer); reject(new RolloutError('aborted during backoff')); };
        signal?.addEventListener('abort', onAbort, { once: true });
        setTimeout(() => signal?.removeEventListener('abort', onAbort), delay + 1);
      });
    }
  }
  return { attempts: cfg.maxAttempts, lastError, delaysMs: delays }; // unreachable
}

/** Convenience: runWithRetry but throws the last error on failure. */
export async function retryOrThrow<T>(
  fn: (attempt: number) => Promise<T>,
  config: Partial<RetryPolicyConfig> = {},
  signal?: AbortSignal,
): Promise<T> {
  const outcome = await runWithRetry(fn, config, signal);
  // Success is signalled by the presence of `value` (it may legitimately be
  // undefined); checking truthiness would turn a successful void call into a
  // retry failure.
  if ('value' in outcome) return outcome.value as T;
  if (outcome.lastError instanceof Error) throw outcome.lastError;
  throw new RolloutError(`retry failed after ${outcome.attempts} attempts: ${String(outcome.lastError)}`);
}
