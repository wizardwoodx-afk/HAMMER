/**
 * Clock-skew compensation: platforms timestamp events in their own clock;
 * the `Date` response header gives the offset. SkewCompensator collects
 * samples, keeps an EWMA (outlier-rejecting), and exposes `now()` plus
 * `toPlatformTime`/`toLocalTime` so resume cursors and TTLs stay correct.
 */
import { ValidationError } from '../../../core/errors/index.js';

/** One skew sample (serverTime - localTime at observation). */
export interface SkewSample {
  localTime: number;
  serverTime: number;
}

/** Parse an HTTP `Date` header into epoch ms (null when malformed). */
export function parseHttpDate(header: string | null | undefined, now = Date.now()): SkewSample | null {
  if (header === null || header === undefined || header.length === 0) return null;
  const ms = Date.parse(header);
  if (Number.isNaN(ms)) return null;
  return { localTime: now, serverTime: ms };
}

/** Options for the compensator. */
export interface SkewCompensatorOptions {
  /** EWMA alpha (default 0.2). */
  alpha?: number;
  /** Reject samples with |offset| beyond this (ms, default 24h). */
  maxPlausibleOffsetMs?: number;
  /** Local clock injection. */
  localNow?: () => number;
}

/**
 * SkewCompensator — exponentially weighted, outlier-rejecting clock offset.
 * `now()` returns the skew-corrected local clock; `offsetMs()` exposes the
 * estimate for diagnostics.
 */
export class SkewCompensator {
  private ewma: number | null = null;
  private sampleCount = 0;
  private readonly alpha: number;
  private readonly maxOffset: number;
  private readonly localNow: () => number;

  constructor(opts: SkewCompensatorOptions = {}) {
    this.alpha = opts.alpha ?? 0.2;
    this.maxOffset = opts.maxPlausibleOffsetMs ?? 24 * 60 * 60 * 1000;
    this.localNow = opts.localNow ?? Date.now;
    if (this.alpha <= 0 || this.alpha > 1) throw new ValidationError('skew alpha must be in (0, 1]');
  }

  /** Feed one sample (server time observed at local time). Returns the updated offset. */
  observe(serverTime: number): number {
    const localTime = this.localNow();
    const offset = serverTime - localTime;
    if (Math.abs(offset) > this.maxOffset) {
      // implausible (DNS hijack, broken header): ignore, keep old estimate
      return this.ewma ?? 0;
    }
    this.ewma = this.ewma === null ? offset : this.alpha * offset + (1 - this.alpha) * this.ewma;
    this.sampleCount++;
    return this.ewma;
  }

  /** Feed a raw Date-header string. */
  observeDateHeader(header: string | null | undefined): number | null {
    const sample = parseHttpDate(header, this.localNow());
    if (!sample) return null;
    return this.observe(sample.serverTime);
  }

  /** Current offset estimate (serverTime ≈ localTime + offset). */
  offsetMs(): number {
    return this.ewma ?? 0;
  }

  /** Number of accepted samples. */
  samples(): number {
    return this.sampleCount;
  }

  /** Skew-corrected "platform time" right now. */
  now(): number {
    return this.localNow() + this.offsetMs();
  }

  /** Convert a platform timestamp into local time. */
  toLocalTime(platformTime: number): number {
    return platformTime - this.offsetMs();
  }

  /** Convert a local timestamp into platform time. */
  toPlatformTime(localTime: number): number {
    return localTime + this.offsetMs();
  }

  /** True when the estimate is within ±tolerance ms of zero. */
  isSynced(toleranceMs = 5_000): boolean {
    return Math.abs(this.offsetMs()) <= toleranceMs;
  }

  /** Drop the estimate (after suspend/resume cycles). */
  reset(): void {
    this.ewma = null;
    this.sampleCount = 0;
  }
}
