/**
 * Per-platform rate-limit models: bucket registries tracking the parsed
 * header snapshots, computing admission decisions locally so the connector
 * avoids 429s instead of merely reacting to them, with per-platform presets
 * (Discord/GitHub-style headers, Slack tiers, Telegram bot limits).
 */
import { ConnectorRateLimitError } from '../errors/index.js';
import type { RateLimitSnapshot, RateLimitStyle } from './headers.js';
import { parseRateLimitHeaders, waitTimeMs } from './headers.js';

/** One tracked bucket. */
export interface BucketState {
  /** Bucket key ('global' or the platform bucket id / route). */
  bucket: string;
  limit: number | null;
  remaining: number | null;
  resetAtMs: number | null;
  global: boolean;
  updatedAt: number;
}

/** Admission decision. */
export interface AdmissionCheck {
  allowed: boolean;
  /** ms to wait when not allowed. */
  waitMs: number;
  bucket: string;
}

/** Platform preset: default limits + header style for local pre-throttling. */
export interface PlatformRateLimitPreset {
  platform: string;
  style: RateLimitStyle;
  /** Default bucket size when headers are absent (null = no local cap). */
  defaultLimit: number | null;
  /** Default window length for local accounting. */
  windowMs: number;
}

/** Reference presets (conservative; real values come from headers). */
export const PLATFORM_RATE_LIMIT_PRESETS: Readonly<Record<string, PlatformRateLimitPreset>> = {
  discord: { platform: 'discord', style: 'discord', defaultLimit: 50, windowMs: 1_000 },
  github: { platform: 'github', style: 'github', defaultLimit: 5_000, windowMs: 3_600_000 },
  slack: { platform: 'slack', style: 'slack', defaultLimit: 1, windowMs: 1_000 },
  telegram: { platform: 'telegram', style: 'telegram', defaultLimit: 30, windowMs: 1_000 },
  whatsapp: { platform: 'whatsapp', style: 'http-standard', defaultLimit: 80, windowMs: 1_000 },
  matrix: { platform: 'matrix', style: 'http-standard', defaultLimit: null, windowMs: 1_000 },
  msgraph: { platform: 'msgraph', style: 'http-standard', defaultLimit: null, windowMs: 1_000 },
};

/** Look up a preset (default: generic HTTP). */
export function presetFor(platform: string): PlatformRateLimitPreset {
  return PLATFORM_RATE_LIMIT_PRESETS[platform] ?? { platform, style: 'http-standard', defaultLimit: null, windowMs: 1_000 };
}

/**
 * RateLimitModel — local bucket registry.
 * - `update(headers)` folds fresh header snapshots into buckets.
 * - `check(bucket)` decides admission locally (0 remaining → wait).
 * - `registerHit(bucket)` decrements local accounting between header refreshes.
 * - `blockedForMs()` exposes the longest active block (for health).
 */
export class RateLimitModel {
  private readonly buckets = new Map<string, BucketState>();
  private readonly preset: PlatformRateLimitPreset;

  constructor(platform: string, private readonly now: () => number = Date.now) {
    this.preset = presetFor(platform);
  }

  /** Platform this model tracks. */
  get platform(): string {
    return this.preset.platform;
  }

  /** Fold response headers into the bucket registry; returns the snapshot. */
  update(headers: Readonly<Record<string, string>>, bucketKey?: string): RateLimitSnapshot {
    const snapshot = parseRateLimitHeaders(headers, this.preset.style, this.now());
    const key = snapshot.bucket ?? bucketKey ?? 'default';
    const existing = this.buckets.get(key);
    this.buckets.set(key, {
      bucket: key,
      limit: snapshot.limit ?? existing?.limit ?? null,
      remaining: snapshot.remaining,
      resetAtMs: snapshot.resetAtMs,
      global: snapshot.global,
      updatedAt: this.now(),
    });
    return snapshot;
  }

  /** Fold an explicit 429 payload (Retry-After already in headers). */
  registerRateLimitHit(headers: Readonly<Record<string, string>>, bucketKey?: string): ConnectorRateLimitError {
    const snapshot = this.update(headers, bucketKey);
    return new ConnectorRateLimitError(
      `${this.preset.platform} rate limited on bucket '${snapshot.bucket ?? bucketKey ?? 'default'}'`,
      this.preset.platform,
      { retryAfterMs: snapshot.retryAfterMs ?? waitTimeMs(snapshot, this.now()), bucket: snapshot.bucket ?? undefined, global: snapshot.global },
    );
  }

  /** Local admission check for a bucket. */
  check(bucket = 'default', now = this.now()): AdmissionCheck {
    const state = this.buckets.get(bucket);
    if (!state || state.remaining === null) {
      return { allowed: true, waitMs: 0, bucket };
    }
    if (state.resetAtMs !== null && state.resetAtMs <= now) {
      // window rolled over without fresh headers: allow
      return { allowed: true, waitMs: 0, bucket };
    }
    if (state.remaining > 0) {
      return { allowed: true, waitMs: 0, bucket };
    }
    const waitMs = state.resetAtMs !== null ? Math.max(1, state.resetAtMs - now) : 1_000;
    return { allowed: false, waitMs, bucket };
  }

  /** Decrement local accounting after an admitted call. */
  registerHit(bucket = 'default'): void {
    const state = this.buckets.get(bucket);
    if (state && state.remaining !== null) {
      state.remaining = Math.max(0, state.remaining - 1);
      state.updatedAt = this.now();
    }
  }

  /** Longest active block across buckets (0 when free). */
  blockedForMs(now = this.now()): number {
    let max = 0;
    for (const state of this.buckets.values()) {
      if (state.remaining === 0 && state.resetAtMs !== null) {
        max = Math.max(max, state.resetAtMs - now);
      }
    }
    return max;
  }

  /** All bucket states (health/telemetry). */
  bucketStates(): BucketState[] {
    return [...this.buckets.values()];
  }

  /** True when any bucket is currently blocked. */
  isBlocked(now = this.now()): boolean {
    return this.blockedForMs(now) > 0;
  }

  /** Drop a bucket's state (e.g. after a successful retry). */
  clear(bucket: string): boolean {
    return this.buckets.delete(bucket);
  }
}
