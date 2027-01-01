// Gateway retry policy: exponential backoff over transport-shaped failures.
/**
 * Retry policy for model calls (Spec §4.1 C1: "provider adapter → retry
 * (exp. backoff, jitter, idempotency key) → fallback chain").
 *
 * The gateway retries ONLY transport/HTTP-5xx-shaped failures:
 *
 * - HTTP `5xx` status mentions (`502`, `503`, `HTTP 500`, …),
 * - timeouts and dropped connections (`timeout`, `ECONNRESET`, `ETIMEDOUT`),
 * - socket-level failures,
 * - plus the single 4xx exception: `429` / rate limiting.
 *
 * Aborts (`AbortError` — user cancellation) are NEVER retried: `retryWith`
 * rethrows them immediately. Other 4xx (bad request, auth, quota, payload
 * too large) are not retried either — retrying a deterministic failure burns
 * budget; the gateway moves to the NEXT PROVIDER instead (fallbacks are
 * attempted on any non-abort provider failure — see `call.ts`).
 *
 * Idempotency: the request's `idempotencyKey` (when the caller provides
 * one) rides every attempt in the transport request meta. Transports MAY
 * ignore it (documented contract in `host/llm.ts`); transports that support
 * idempotent execution use it to deduplicate our retries server-side.
 *
 * Backoff schedule (from `shared/async.backoffDelay`): exponential with
 * jitter, capped — attempt 1 waits ~400ms, attempt 2 ~800ms, attempt 3
 * ~1.6s by default, each ±30% jitter so concurrent runs don't thunder-herd
 * a recovering provider.
 */

import type { LlmTransportResponse } from "../host/llm";
import { AbortError } from "../shared/errors";
import { retryWith } from "../shared/async";
import type { RetryPolicy } from "../shared/async";
import type { RetryOptions } from "./types";

// ---------------------------------------------------------------------------
// Retryable-error classification
// ---------------------------------------------------------------------------

/** Transport/HTTP-5xx-shaped failure markers (case-insensitive). */
export const RETRYABLE_PATTERN = /5\d\d|timeout|timed out|ECONN|socket|ETIMEDOUT|EAI_AGAIN/i;

/** Rate-limiting markers — the ONLY retryable 4xx family. */
export const RATE_LIMIT_PATTERN = /429|rate.?limit|too many requests/i;

/** Never-retry markers (hard client errors the server will reject again). */
const NON_RETRYABLE_PATTERN = /4\d\d/;

/** How deep to scan structured error details for status markers. */
const DETAILS_SCAN_LIMIT = 500;

/**
 * The coarse failure taxonomy the retry policy decides over.
 *
 * - `rate_limited` — retryable (the ONLY 4xx that is); backoff gives the
 *   provider's quota window time to refill.
 * - `transient` — 5xx/timeout/socket shaped; retryable against the same
 *   provider.
 * - `client_error` — a hard 4xx; not retried (deterministic failure), the
 *   gateway falls back to the next provider instead.
 * - `aborted` — cooperative cancellation; never retried anywhere.
 * - `unknown` — nothing recognizable; conservative default is NOT retrying
 *   (an unidentified failure may be non-idempotent).
 */
export type TransportErrorClass =
  | "rate_limited"
  | "transient"
  | "client_error"
  | "aborted"
  | "unknown";

/**
 * Extract the searchable text of an unknown thrown value: message + engine
 * code + a bounded slice of structured details. Transport failures arrive
 * as Error subclasses (message carries the HTTP shape) or wrapped
 * EngineErrors whose details may hold a status code.
 */
function errorText(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) {
    const parts = [error.message];
    // SAFETY: EngineError exposes code/details as unknown-safe fields; a
    // bounded details slice covers wrapped transport payloads.
    const maybe = error as { code?: unknown; details?: unknown };
    if (typeof maybe.code === "string") parts.push(maybe.code);
    if (maybe.details !== undefined && maybe.details !== null) {
      try {
        parts.push(JSON.stringify(maybe.details).slice(0, DETAILS_SCAN_LIMIT));
      } catch {
        // Non-serializable details — the message is still searchable.
      }
    }
    return parts.join(" ");
  }
  return String(error);
}

/**
 * Classify an unknown transport error into the {@link TransportErrorClass}
 * taxonomy. Pure string-shape matching over the error's message, engine
 * code, and a bounded slice of its structured details — deliberately cheap
 * and provider-agnostic (transports differ in how they surface status).
 *
 * @param error - the thrown value from a transport call
 * @returns the failure class
 * @example
 * ```ts
 * classifyTransportError(new Error("HTTP 503 Service Unavailable")); // "transient"
 * classifyTransportError(new Error("429 rate limit hit")); // "rate_limited"
 * classifyTransportError(new AbortError("cancelled")); // "aborted"
 * ```
 */
export function classifyTransportError(error: unknown): TransportErrorClass {
  // Aborts are cooperative cancellation — never retried anywhere.
  if (error instanceof AbortError) return "aborted";
  const text = errorText(error);
  if (text.length === 0) return "unknown";
  if (RATE_LIMIT_PATTERN.test(text)) return "rate_limited";
  if (RETRYABLE_PATTERN.test(text)) return "transient";
  if (NON_RETRYABLE_PATTERN.test(text)) return "client_error";
  return "unknown";
}

/**
 * True when the error looks like a transient transport/HTTP-5xx failure
 * (or a rate limit) and is worth retrying against the SAME provider.
 *
 * @param error - the thrown value from a transport call
 * @returns retryable classification
 * @example
 * ```ts
 * isRetryableTransportError(new Error("HTTP 503 Service Unavailable")); // true
 * isRetryableTransportError(new Error("HTTP 400 Bad Request")); // false
 * isRetryableTransportError(new Error("429 rate limit hit")); // true
 * ```
 */
export function isRetryableTransportError(error: unknown): boolean {
  const cls = classifyTransportError(error);
  return cls === "rate_limited" || cls === "transient";
}

// ---------------------------------------------------------------------------
// Policy construction
// ---------------------------------------------------------------------------

/** Default attempts per provider (Spec §4.1: exp. backoff with jitter). */
export const DEFAULT_RETRY_ATTEMPTS = 3;
/** Default backoff base (ms) — matches shared/async defaults. */
export const DEFAULT_RETRY_BASE_MS = 400;
/** Default backoff cap (ms). */
export const DEFAULT_RETRY_CAP_MS = 8_000;

/**
 * Build the gateway retry policy.
 *
 * The `shouldRetry` classifier is {@link isRetryableTransportError}; backoff
 * schedule comes from `shared/async.backoffDelay` (exponential, jittered,
 * capped). `onRetry` hooks the gateway's event emission (attempt counters).
 *
 * @param options - overrides (maxAttempts / baseMs / capMs)
 * @param onRetry - optional per-retry callback (events/metrics)
 * @returns the policy for `retryWith`
 */
export function gatewayRetryPolicy(
  options?: RetryOptions,
  onRetry?: (error: unknown, attempt: number, delayMs: number) => void,
): RetryPolicy {
  return {
    maxAttempts: options?.maxAttempts ?? DEFAULT_RETRY_ATTEMPTS,
    baseMs: options?.baseMs ?? DEFAULT_RETRY_BASE_MS,
    capMs: options?.capMs ?? DEFAULT_RETRY_CAP_MS,
    shouldRetry: (error: unknown) => isRetryableTransportError(error),
    onRetry,
  };
}

/**
 * Human-facing description of the effective retry policy — the settings UI
 * renders this next to each provider ("3 attempts, backoff 400ms→8s,
 * 5xx/timeouts/429 only").
 *
 * @param options - the effective overrides (defaults applied)
 * @returns a compact, stable description string
 */
export function describeRetryPolicy(options?: RetryOptions): string {
  const attempts = options?.maxAttempts ?? DEFAULT_RETRY_ATTEMPTS;
  const baseMs = options?.baseMs ?? DEFAULT_RETRY_BASE_MS;
  const capMs = options?.capMs ?? DEFAULT_RETRY_CAP_MS;
  return `${attempts} attempts, exponential backoff ${baseMs}ms→${capMs}ms (±30% jitter), retrying 5xx/timeout/socket/429 only; aborts and other 4xx never retried`;
}

/**
 * Build the warning string the gateway attaches to a response when a
 * transport attempt was retried (one per retry, attempt-numbered).
 *
 * @param providerId - the provider being retried
 * @param attempt - the attempt that just failed (1-based)
 * @param error - the failure that triggered the retry
 * @returns a one-line warning, e.g. `transport_retry:zai:attempt:1:HTTP 503`
 */
export function retryWarningFor(providerId: string, attempt: number, error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const collapsed = message.replace(/\s+/g, " ").trim();
  const brief = collapsed.length <= 120 ? collapsed : `${collapsed.slice(0, 119)}…`;
  return `transport_retry:${providerId}:attempt:${attempt}:${brief}`;
}

// ---------------------------------------------------------------------------
// Convenience wrapper
// ---------------------------------------------------------------------------

/**
 * Run one provider attempt under the gateway retry policy.
 *
 * Thin sugar over `retryWith(gatewayRetryPolicy(...), fn)` so `call.ts`
 * stays focused on the attempt chain. The function passed here is expected
 * to be idempotent on retries: provider adapters rebuild the transport
 * request each attempt and pass the caller's `idempotencyKey` through the
 * transport request meta (transports may ignore it — documented).
 *
 * @param fn - the attempt function (attempt number 1-based)
 * @param options - policy overrides
 * @param onRetry - per-retry callback (events/metrics)
 * @returns the successful attempt's response
 * @throws {AbortError} when the caller aborted (never retried)
 * @throws the last error when attempts are exhausted or the error is not
 *         retryable (wrapped to EngineError by `retryWith`)
 */
export async function callWithRetry<T = LlmTransportResponse>(
  fn: (attempt: number) => Promise<T>,
  options?: RetryOptions,
  onRetry?: (error: unknown, attempt: number, delayMs: number) => void,
): Promise<T> {
  return retryWith(gatewayRetryPolicy(options, onRetry), fn);
}
