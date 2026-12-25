/**
 * Retry/backoff and transient-error classification (blueprint §16.3).
 *
 * Transient network/rate-limit errors retry within bounds. Invalid auth or
 * policy rejections never retry: retrying them is pointless and hides bugs.
 */

import { CoWorkError, type ErrorCode } from "@co-think/contracts";

const TRANSIENT_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  "common/timeout",
  "common/rate-limited",
  "provider/request-failed",
  "provider/overloaded",
  "provider/stream-interrupted",
]);

const NON_RETRYABLE_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  "provider/auth-failed",
  "provider/policy-blocked",
  "provider/schema-violation",
  "provider/unsupported-capability",
  "provider/context-too-large",
  "policy/denied",
  "policy/network-denied",
  "policy/ssrf-blocked",
]);

export function isTransient(error: CoWorkError): boolean {
  if (NON_RETRYABLE_CODES.has(error.code)) {
    return false;
  }
  if (error.code === "provider/invalid-response") {
    // malformed payload: retrying the same prompt rarely helps, but a single
    // repair attempt is handled by the gateway, not the retry loop
    return false;
  }
  return TRANSIENT_CODES.has(error.code);
}

export function classifyHttpStatus(status: number): { retryable: boolean; code: ErrorCode } {
  if (status === 401 || status === 403) {
    return { retryable: false, code: "provider/auth-failed" };
  }
  if (status === 429) {
    return { retryable: true, code: "common/rate-limited" };
  }
  if (status === 529 || status === 503) {
    return { retryable: true, code: "provider/overloaded" };
  }
  if (status >= 500) {
    return { retryable: true, code: "provider/request-failed" };
  }
  if (status === 413 || status === 400) {
    return { retryable: false, code: "provider/context-too-large" };
  }
  return { retryable: false, code: "provider/request-failed" };
}

export interface BackoffPolicy {
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
  readonly maxAttempts: number;
}

export const DEFAULT_BACKOFF: BackoffPolicy = {
  baseDelayMs: 600,
  maxDelayMs: 15_000,
  maxAttempts: 3,
};

export function delayForAttempt(policy: BackoffPolicy, attempt: number): number {
  const exponential = policy.baseDelayMs * Math.pow(2, Math.max(0, attempt - 1));
  const capped = Math.min(policy.maxDelayMs, exponential);
  // full jitter
  return Math.floor(Math.random() * capped);
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    if (signal !== undefined) {
      const onAbort = (): void => {
        clearTimeout(timer);
        reject(new CoWorkError({ code: "common/cancelled", message: "sleep aborted" }));
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

export async function withRetry<T>(
  fn: (attempt: number) => Promise<T>,
  options: {
    policy?: BackoffPolicy;
    signal?: AbortSignal;
    isRetryable?: (error: CoWorkError) => boolean;
  } = {},
): Promise<T> {
  const policy = options.policy ?? DEFAULT_BACKOFF;
  const retryableCheck = options.isRetryable ?? isTransient;
  let attempt = 0;
  let lastError: CoWorkError | null = null;
  while (attempt < policy.maxAttempts) {
    attempt += 1;
    try {
      return await fn(attempt);
    } catch (thrown) {
      const error = thrown instanceof CoWorkError ? thrown : new CoWorkError({ code: "provider/request-failed", message: String((thrown as Error)?.message ?? thrown) });
      lastError = error;
      if (!retryableCheck(error) || attempt >= policy.maxAttempts) {
        throw error;
      }
      if (options.signal?.aborted) {
        throw error;
      }
      await sleep(delayForAttempt(policy, attempt), options.signal);
    }
  }
  throw lastError ?? new CoWorkError({ code: "provider/request-failed", message: "retry loop exited unexpectedly" });
}
