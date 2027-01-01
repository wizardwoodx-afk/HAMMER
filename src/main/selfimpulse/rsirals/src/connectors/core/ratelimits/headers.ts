/**
 * Rate-limit header parsing: normalize the divergent per-platform header
 * conventions (Discord/GitHub/Twitter `x-ratelimit-*` epoch resets, Slack
 * app tiers, Microsoft `Retry-After` HTTP-dates, Telegram body-borne
 * retry_after) into one `RateLimitSnapshot`. `parseRetryAfter` handles both
 * delta-seconds and HTTP-date forms (RFC 7231 §7.1.3).
 */
import { ValidationError } from '../../../core/errors/index.js';

/** Normalized snapshot of a platform's rate-limit state. */
export interface RateLimitSnapshot {
  /** Total requests allowed in the window (when known). */
  limit: number | null;
  /** Remaining requests in the window. */
  remaining: number | null;
  /** Epoch ms when the window resets (derived, absolute). */
  resetAtMs: number | null;
  /** Milliseconds until reset (derived, relative — convenient for waits). */
  resetAfterMs: number | null;
  /** Bucket id when the platform names one (Discord). */
  bucket: string | null;
  /** Platform-wide throttle (Discord x-ratelimit-global). */
  global: boolean;
  /** Header style that produced this snapshot. */
  style: RateLimitStyle;
  /** Raw Retry-After value when present (ms). */
  retryAfterMs: number | null;
}

/** Supported header conventions. */
export type RateLimitStyle =
  | 'discord' // x-ratelimit-limit/remaining/reset(epoch s)/reset-after/bucket/global
  | 'github' // x-ratelimit-limit/remaining/reset(epoch s)
  | 'slack' // x-accepted-usage-tier / Retry-After + app_rate_limited body
  | 'telegram' // body-borne retry_after surfaced as header
  | 'http-standard'; // plain Retry-After only

/** Case-insensitive header lookup. */
export function headerValue(headers: Readonly<Record<string, string>>, name: string): string | null {
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return v;
  }
  return null;
}

/** Parse `Retry-After`: delta-seconds OR HTTP-date (returns ms). */
export function parseRetryAfter(value: string | null | undefined, nowMs = Date.now()): number | null {
  if (value === null || value === undefined || value.length === 0) return null;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) {
    return parseInt(trimmed, 10) * 1000;
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed)) {
    return Math.max(0, parsed - nowMs);
  }
  return null;
}

/** Parse an epoch-seconds float (Discord reset) into ms. */
export function parseEpochSeconds(value: string | null): number | null {
  if (value === null) return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 1000);
}

/** Parse an integer header value. */
export function parseIntHeader(value: string | null): number | null {
  if (value === null || value.length === 0) return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.floor(n) : null;
}

/**
 * Parse headers into a RateLimitSnapshot for the given style.
 * `nowMs` anchors relative→absolute conversion (injectable for tests).
 */
export function parseRateLimitHeaders(
  headers: Readonly<Record<string, string>>,
  style: RateLimitStyle = 'http-standard',
  nowMs = Date.now(),
): RateLimitSnapshot {
  const retryAfterRaw = headerValue(headers, 'retry-after');
  const retryAfterMs = parseRetryAfter(retryAfterRaw, nowMs);

  switch (style) {
    case 'discord': {
      const limit = parseIntHeader(headerValue(headers, 'x-ratelimit-limit'));
      const remaining = parseIntHeader(headerValue(headers, 'x-ratelimit-remaining'));
      const resetAfterRaw = headerValue(headers, 'x-ratelimit-reset-after');
      const resetAfterS = Number(resetAfterRaw);
      const resetAfterMs = Number.isFinite(resetAfterS) ? Math.round(resetAfterS * 1000) : null;
      const resetAtMs = parseEpochSeconds(headerValue(headers, 'x-ratelimit-reset'));
      const globalRaw = headerValue(headers, 'x-ratelimit-global');
      const scopeRaw = headerValue(headers, 'x-ratelimit-scope');
      return {
        limit,
        remaining,
        resetAtMs,
        resetAfterMs,
        bucket: headerValue(headers, 'x-ratelimit-bucket'),
        global: globalRaw === 'true' || scopeRaw === 'global',
        style,
        retryAfterMs,
      };
    }
    case 'github': {
      const limit = parseIntHeader(headerValue(headers, 'x-ratelimit-limit'));
      const remaining = parseIntHeader(headerValue(headers, 'x-ratelimit-remaining'));
      const resetAtMs = parseEpochSeconds(headerValue(headers, 'x-ratelimit-reset'));
      return {
        limit,
        remaining,
        resetAtMs,
        resetAfterMs: resetAtMs !== null ? Math.max(0, resetAtMs - nowMs) : null,
        bucket: null,
        global: false,
        style,
        retryAfterMs,
      };
    }
    case 'slack': {
      // Slack: no header counters; 429s carry Retry-After, 200s carry the tier.
      const tier = parseIntHeader(headerValue(headers, 'x-accepted-usage-tier'));
      const limited = headerValue(headers, 'x-app-rate-limited');
      return {
        limit: null,
        remaining: null,
        resetAtMs: retryAfterMs !== null ? nowMs + retryAfterMs : null,
        resetAfterMs: retryAfterMs,
        bucket: tier !== null ? `tier:${tier}` : null,
        global: limited !== null,
        style,
        retryAfterMs,
      };
    }
    case 'telegram': {
      // Telegram reports retry_after in the 429 body; transports surface it as a header.
      const retryAfterS = parseIntHeader(headerValue(headers, 'x-telegram-retry-after'));
      const afterMs = retryAfterS !== null ? retryAfterS * 1000 : retryAfterMs;
      return {
        limit: null,
        remaining: null,
        resetAtMs: afterMs !== null ? nowMs + afterMs : null,
        resetAfterMs: afterMs,
        bucket: null,
        global: false,
        style,
        retryAfterMs: afterMs,
      };
    }
    case 'http-standard':
      return {
        limit: null,
        remaining: null,
        resetAtMs: retryAfterMs !== null ? nowMs + retryAfterMs : null,
        resetAfterMs: retryAfterMs,
        bucket: null,
        global: false,
        style,
        retryAfterMs,
      };
    default: {
      // Exhaustiveness guard (never reached).
      const never: never = style;
      throw new ValidationError(`unknown rate-limit style '${String(never)}'`);
    }
  }
}

/** Style detection heuristics (for transports that see raw headers). */
export function detectRateLimitStyle(headers: Readonly<Record<string, string>>): RateLimitStyle {
  if (headerValue(headers, 'x-ratelimit-bucket') !== null || headerValue(headers, 'x-ratelimit-reset-after') !== null) {
    return 'discord';
  }
  if (headerValue(headers, 'x-ratelimit-limit') !== null && headerValue(headers, 'x-ratelimit-reset') !== null) {
    return 'github';
  }
  if (headerValue(headers, 'x-accepted-usage-tier') !== null || headerValue(headers, 'x-app-rate-limited') !== null) {
    return 'slack';
  }
  if (headerValue(headers, 'x-telegram-retry-after') !== null) {
    return 'telegram';
  }
  return 'http-standard';
}

/** True when the snapshot indicates an exhausted window right now. */
export function isExhausted(snapshot: RateLimitSnapshot, nowMs = Date.now()): boolean {
  if (snapshot.remaining !== null && snapshot.remaining <= 0) return true;
  if (snapshot.retryAfterMs !== null && snapshot.retryAfterMs > 0) return true;
  if (snapshot.resetAtMs !== null && snapshot.resetAtMs > nowMs && snapshot.remaining === 0) return true;
  return false;
}

/** ms to wait before the window resets (0 when free). */
export function waitTimeMs(snapshot: RateLimitSnapshot, nowMs = Date.now()): number {
  const candidates: number[] = [];
  if (snapshot.retryAfterMs !== null) candidates.push(snapshot.retryAfterMs);
  if (snapshot.resetAfterMs !== null) candidates.push(snapshot.resetAfterMs);
  if (snapshot.resetAtMs !== null) candidates.push(Math.max(0, snapshot.resetAtMs - nowMs));
  if (candidates.length === 0) return 0;
  return Math.max(0, ...candidates);
}
