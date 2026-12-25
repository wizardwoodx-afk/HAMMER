/**
 * shared/core/retry.ts — Deterministic retry with backoff + jitter.
 */

/** Retry policy for one operation class. */
export interface RetryPolicy {
  readonly maxAttempts: number;
  readonly baseBackoffMs: number;
  readonly maxBackoffMs: number;
}

/** Default policy: 3 attempts, 50ms base, 2s ceiling. */
export const DEFAULT_RETRY: RetryPolicy = { maxAttempts: 3, baseBackoffMs: 50, maxBackoffMs: 2_000 };

/**
 * Compute the backoff for attempt n (1-based) with exponential growth,
 * ceiling and rng-sourced jitter in [0, 0.3 * backoff].
 */
export function backoffFor(policy: RetryPolicy, attempt: number, rng: () => number): number {
  if (attempt < 1) return 0;
  const raw = policy.baseBackoffMs * 2 ** (attempt - 1);
  const capped = Math.min(raw, policy.maxBackoffMs);
  const jitter = rng() * 0.3 * capped;
  return Math.round(capped + jitter);
}

/**
 * Run a thunk under the policy. `classify` decides retryability.
 */
export async function retryWith<T>(
  policy: RetryPolicy,
  rng: () => number,
  thunk: (attempt: number) => Promise<T>,
  classify: (error: unknown) => { readonly retryable: boolean; readonly reason: string },
): Promise<{ ok: true; value: T; attempts: number } | { ok: false; reason: string; attempts: number }> {
  let attempt = 1;
  for (;;) {
    try {
      const value = await thunk(attempt);
      return { ok: true, value, attempts: attempt };
    } catch (error) {
      const verdict = classify(error);
      if (!verdict.retryable || attempt >= policy.maxAttempts) {
        return { ok: false, reason: verdict.reason, attempts: attempt };
      }
      backoffFor(policy, attempt, rng);
      attempt += 1;
    }
  }
}
