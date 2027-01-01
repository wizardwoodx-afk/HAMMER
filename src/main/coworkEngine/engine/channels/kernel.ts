// Shared adapter kernel — rate bucket, HTTP, clamping, report builders.
/**
 * The runtime kernel every channel adapter shares:
 *
 * - {@link TokenBucket} — in-memory, per-channel sliding-window rate
 *   limiter (timestamps array).
 * - {@link postJson} — the ONLY way adapters talk HTTP: POST through the
 *   injected `HostNet` port under a hard 10 s timeout, with URLs masked
 *   before they can reach an error message.
 * - JSON field extractors for provider payload boundaries.
 * - {@link clampChannelText} / {@link sanitizeForReport} — outbound text
 *   clamping and credential scrubbing for reports.
 * - {@link deliveryOk} / {@link deliveryFailure} — uniform reports.
 *
 * Security invariants enforced here (see `./types.ts` for the full model):
 * no resolved secret ever reaches a report or log line, and every network
 * call is timeout-bounded so a stuck provider cannot stall a run.
 */

import type { HostNet, HostTime } from "../host/types";
import { AbortError } from "../shared/errors";
import { sleep, withTimeout } from "../shared/async";
import { contentFingerprint, stableStringify } from "../shared/json";
import type { ChannelFailureCode, DeliveryReport } from "./types";
import { DEFAULT_REQUEST_TIMEOUT_MS, MAX_REPORT_MESSAGE_CHARS } from "./types";

// ---------------------------------------------------------------------------
// Token bucket (sliding-window rate discipline)
// ---------------------------------------------------------------------------

/** Construction options for {@link TokenBucket}. */
export interface TokenBucketOptions {
  /** Channel label for diagnostics (never a secret). */
  name: string;
  /** Max acquisitions per sliding window (the sustained rate). */
  limit: number;
  /** Sliding window length in ms. */
  windowMs: number;
  /**
   * Extra one-shot capacity above `limit`, tolerated in a burst. Because the
   * window slides, burst slots replenish one full window after the burst —
   * sustained throughput converges to `limit / windowMs`.
   */
  burst?: number;
  /** Max total wait for a slot before `acquire` gives up (default 10 s). */
  maxWaitMs?: number;
  clock: HostTime;
}

/**
 * In-memory, per-channel sliding-window rate limiter (timestamps array).
 *
 * Every acquisition records its monotonic timestamp; an acquisition is
 * allowed while fewer than `limit + burst` timestamps sit inside the window.
 * `acquire` waits (sleep, never busy-loop) until the oldest timestamp leaves
 * the window, bounded by `maxWaitMs` — beyond that it resolves `false` so
 * callers can fail fast instead of stalling a run.
 */
export class TokenBucket {
  private readonly name: string;
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly capacity: number;
  private readonly maxWaitMs: number;
  private readonly clock: HostTime;
  private readonly acquisitionMs: number[] = [];

  constructor(options: TokenBucketOptions) {
    if (options.limit < 1) throw new RangeError(`TokenBucket(${options.name}): limit must be >= 1`);
    if (options.windowMs < 1) {
      throw new RangeError(`TokenBucket(${options.name}): windowMs must be >= 1`);
    }
    this.name = options.name;
    this.limit = options.limit;
    this.windowMs = options.windowMs;
    this.capacity = options.limit + Math.max(0, options.burst ?? 0);
    this.maxWaitMs = options.maxWaitMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.clock = options.clock;
  }

  /** Non-blocking acquire: true when a slot was taken immediately. */
  tryAcquire(): boolean {
    const now = this.clock.monotonicMs();
    this.prune(now);
    if (this.acquisitionMs.length >= this.capacity) return false;
    this.acquisitionMs.push(now);
    return true;
  }

  /**
   * Acquire a slot, sleeping until one frees (bounded by `maxWaitMs`).
   *
   * @returns false when the wait budget ran out (caller should fail fast
   * with a rate-limit report); rejects with AbortError if `signal` fires.
   */
  async acquire(signal?: AbortSignal): Promise<boolean> {
    const startedAt = this.clock.monotonicMs();
    for (;;) {
      if (this.tryAcquire()) return true;
      const now = this.clock.monotonicMs();
      const oldest = this.acquisitionMs[0] ?? now;
      const slotFreesInMs = Math.max(1, oldest + this.windowMs - now);
      const waitedMs = now - startedAt;
      if (waitedMs + slotFreesInMs > this.maxWaitMs) return false;
      await sleep(Math.min(slotFreesInMs, this.maxWaitMs - waitedMs + 1), signal);
    }
  }

  /** Current occupancy for diagnostics (never includes secrets). */
  snapshot(): { name: string; used: number; capacity: number; windowMs: number; limit: number } {
    this.prune(this.clock.monotonicMs());
    return {
      name: this.name,
      used: this.acquisitionMs.length,
      capacity: this.capacity,
      windowMs: this.windowMs,
      limit: this.limit,
    };
  }

  /** Drop timestamps that left the window (array is ascending). */
  private prune(now: number): void {
    const horizon = now - this.windowMs;
    while (this.acquisitionMs.length > 0 && (this.acquisitionMs[0] ?? 0) <= horizon) {
      this.acquisitionMs.shift();
    }
  }
}

// ---------------------------------------------------------------------------
// HTTP kernel
// ---------------------------------------------------------------------------

/** A POST request through the host net port. */
export interface HttpJsonRequest {
  url: string;
  body: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** A parsed HTTP response; `json` is present only for JSON-looking bodies. */
export interface HttpJsonResponse {
  status: number;
  headers: Record<string, string>;
  bodyText: string;
  json?: unknown;
}

/** Transport-level outcome: response received, or a typed transport failure. */
export type HttpOutcome =
  | { ok: true; response: HttpJsonResponse }
  | { ok: false; code: "channels.network" | "channels.timeout"; message: string };

/**
 * POST a JSON body through the host net port under a hard timeout.
 *
 * The timeout is enforced twice (passed to the host AND via `withTimeout`)
 * so a host that ignores `timeoutMs` cannot hang a run. Caller-initiated
 * aborts propagate as AbortError; timeouts convert to a typed failure.
 * Note: a host that leaks the raw URL in its own abort error is outside
 * this module's control — every message that enters a report is passed
 * through {@link sanitizeForReport} by the adapters.
 */
export async function postJson(net: HostNet, req: HttpJsonRequest): Promise<HttpOutcome> {
  const timeoutMs = req.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  try {
    const raw = await withTimeout(
      net.fetch(req.url, {
        method: "POST",
        headers: { "content-type": "application/json", ...req.headers },
        body: req.body,
        timeoutMs,
        signal: req.signal,
      }),
      timeoutMs,
      `channels POST ${safeUrlForLog(req.url)}`,
    );
    if (!raw.ok) {
      return {
        ok: false,
        code: "channels.network",
        message: `host fetch failed (${raw.code}): ${raw.message}`,
      };
    }
    return {
      ok: true,
      response: {
        status: raw.status,
        headers: raw.headers,
        bodyText: raw.body,
        json: parseJsonBody(raw.body),
      },
    };
  } catch (e) {
    if (e instanceof AbortError) {
      if (req.signal?.aborted) throw e;
      return {
        ok: false,
        code: "channels.timeout",
        message: `request exceeded the ${timeoutMs}ms budget (POST ${safeUrlForLog(req.url)})`,
      };
    }
    return {
      ok: false,
      code: "channels.network",
      message: e instanceof Error ? e.message : String(e),
    };
  }
}

/**
 * Deterministic serialization for outbound bodies (CONVENTIONS §4).
 * Sorted keys also make HMAC signatures reproducible on the receiver side.
 */
export function jsonBody(value: unknown): string {
  return stableStringify(value);
}

/** Case-insensitive header lookup (host header casing is not guaranteed). */
export function headerValue(headers: Record<string, string>, name: string): string | undefined {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) return value;
  }
  return undefined;
}

/** Narrow an unknown value to a plain object record (parse boundary). */
export function jsonRecord(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  // SAFETY: typeof object + not array + not null ⇒ record-shaped; every
  // field read at a call site re-narrows the value before use.
  return value as Record<string, unknown>;
}

/** String field of a JSON record, or undefined. */
export function jsonStringField(value: unknown, field: string): string | undefined {
  const record = jsonRecord(value);
  const raw = record?.[field];
  return typeof raw === "string" ? raw : undefined;
}

/** Finite number field of a JSON record, or undefined. */
export function jsonNumberField(value: unknown, field: string): number | undefined {
  const record = jsonRecord(value);
  const raw = record?.[field];
  return typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;
}

/** Parse a response body as JSON when it plausibly is JSON. */
function parseJsonBody(bodyText: string): unknown {
  const trimmed = bodyText.trim();
  if (trimmed.length === 0) return undefined;
  if (!(trimmed.startsWith("{") || trimmed.startsWith("["))) return undefined;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Mask a URL for logs/error messages: drops fragment/query, masks userinfo,
 * and masks path segments that embed secrets (Telegram `/bot<token>/`).
 */
export function safeUrlForLog(rawUrl: string): string {
  const noFragment = rawUrl.split("#")[0] ?? "";
  const noQuery = noFragment.split("?")[0] ?? "";
  const credentialed = /^([a-z][a-z0-9+.-]*:\/\/)([^@/\s]+@)(.+)$/i.exec(noQuery);
  const bare = credentialed ? `${credentialed[1]}***@${credentialed[3]}` : noQuery;
  return bare.replace(/(\/bot)[^/]+/i, "$1***");
}

// ---------------------------------------------------------------------------
// Text safety + report builders
// ---------------------------------------------------------------------------

/** Clamp text to `maxChars`, appending an explicit truncation marker. */
export function clampChannelText(text: string, maxChars: number): { text: string; clipped: boolean } {
  if (maxChars < 1) throw new RangeError("clampChannelText: maxChars must be >= 1");
  if (text.length <= maxChars) return { text, clipped: false };
  // Largest `kept` such that kept + marker(text.length - kept) fits exactly:
  // the total is non-decreasing in `kept`, so scan downward and stop at the
  // first fit (at most a handful of iterations around digit boundaries).
  for (let kept = Math.min(text.length - 1, maxChars - 1); kept >= 1; kept--) {
    const dropped = text.length - kept;
    const marker = `\n[… truncated ${dropped} chars]`;
    if (kept + marker.length <= maxChars) {
      return { text: text.slice(0, kept) + marker, clipped: true };
    }
  }
  return { text: text.slice(0, maxChars), clipped: true };
}

/**
 * Scrub a provider/host message before it enters a {@link DeliveryReport}:
 * collapse whitespace, replace any occurrence of the given secret values
 * with `[redacted]`, and clamp to {@link MAX_REPORT_MESSAGE_CHARS}.
 * Secrets shorter than 4 chars are skipped (they would over-redact).
 */
export function sanitizeForReport(message: string, secrets: readonly string[]): string {
  let out = message.replace(/\s+/g, " ").trim();
  for (const secret of secrets) {
    if (secret.length >= 4) out = out.split(secret).join("[redacted]");
  }
  if (out.length > MAX_REPORT_MESSAGE_CHARS) {
    out = `${out.slice(0, MAX_REPORT_MESSAGE_CHARS - 1)}…`;
  }
  return out;
}

/** Build a success report; `at` comes from the injected clock. */
export function deliveryOk(
  channelId: string,
  clock: HostTime,
  durationMs: number,
  message?: string,
): DeliveryReport {
  return {
    channelId,
    ok: true,
    at: clock.nowIso(),
    durationMs,
    ...(message !== undefined ? { message: sanitizeForReport(message, []) } : {}),
  };
}

/** Build a failure report with a stable code and a pre-scrubbed message. */
export function deliveryFailure(
  channelId: string,
  clock: HostTime,
  durationMs: number,
  code: ChannelFailureCode,
  message: string,
): DeliveryReport {
  return {
    channelId,
    ok: false,
    at: clock.nowIso(),
    durationMs,
    code,
    message: sanitizeForReport(message, []),
  };
}

/**
 * Fallback digest for event payloads when no crypto port is injected:
 * 13 hex chars — satisfies the ledger's `Digest16` fragment (8–64 chars).
 */
export function fallbackTextDigest(text: string): string {
  return contentFingerprint(text);
}
