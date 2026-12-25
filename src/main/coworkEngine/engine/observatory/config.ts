/**
 * Observatory configuration.
 *
 * A shallow partial arrives from the caller; resolveObservatoryConfig fills
 * and clamps every knob and returns a frozen object. Bad values degrade to
 * the nearest sane default rather than breaking construction.
 */

import type { SamplingStrategy, SloBurnAlertWindow } from "./types";

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;
const MS_PER_DAY = 24 * MS_PER_HOUR;

/** Default multi-window burn alerts: the classic fast and slow pair. */
export const DEFAULT_BURN_ALERTS: readonly SloBurnAlertWindow[] = Object.freeze([
  { windowMs: MS_PER_HOUR, factor: 14.4 },
  { windowMs: 6 * MS_PER_HOUR, factor: 6 },
]);

/** Default objective window (one budget period). */
export const DEFAULT_SLO_WINDOW_MS = 30 * MS_PER_DAY;

/** The full effective configuration. */
export interface ObservatoryConfig {
  readonly sampling: {
    readonly strategy: SamplingStrategy;
    readonly ratio: number;
    readonly ratePerSecond: number;
    readonly tail: {
      readonly keepErrors: boolean;
      readonly slowThresholdMs: number;
      readonly residualKeepRatio: number;
      readonly keepPerMinuteCap: number;
    };
  };
  readonly rollups: {
    readonly maxBufferedSamples: number;
    readonly maxSeries: number;
    readonly sketchCap: number;
  };
  readonly slo: {
    readonly armingMs: number;
    readonly breachMs: number;
    readonly recoveryMs: number;
    readonly ackTtlMs: number;
    readonly recoveryFactor: number;
    readonly tickMs: number;
  };
}

/** Caller-supplied partial configuration. */
export interface ObservatoryConfigInput {
  readonly sampling?: {
    readonly strategy?: SamplingStrategy;
    readonly ratio?: number;
    readonly ratePerSecond?: number;
    readonly tail?: {
      readonly keepErrors?: boolean;
      readonly slowThresholdMs?: number;
      readonly residualKeepRatio?: number;
      readonly keepPerMinuteCap?: number;
    };
  };
  readonly rollups?: {
    readonly maxBufferedSamples?: number;
    readonly maxSeries?: number;
    readonly sketchCap?: number;
  };
  readonly slo?: {
    readonly armingMs?: number;
    readonly breachMs?: number;
    readonly recoveryMs?: number;
    readonly ackTtlMs?: number;
    readonly recoveryFactor?: number;
    readonly tickMs?: number;
  };
}

function clampNum(value: number | undefined, min: number, max: number, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function clampInt(value: number | undefined, min: number, max: number, fallback: number): number {
  return Math.round(clampNum(value, min, max, fallback));
}

/** Fill, clamp and freeze the effective configuration. */
export function resolveObservatoryConfig(input: ObservatoryConfigInput = {}): ObservatoryConfig {
  const sampling = input.sampling ?? {};
  const rollups = input.rollups ?? {};
  const slo = input.slo ?? {};
  const strategy: SamplingStrategy = (
    ["always", "never", "probabilistic", "rate_limited"] as readonly string[]
  ).includes(sampling.strategy ?? "probabilistic")
    ? sampling.strategy ?? "probabilistic"
    : "probabilistic";

  return deepFreeze({
    sampling: {
      strategy,
      ratio: clampNum(sampling.ratio, 0, 1, 0.25),
      ratePerSecond: clampInt(sampling.ratePerSecond, 1, 10_000, 50),
      tail: {
        keepErrors: sampling.tail?.keepErrors ?? true,
        slowThresholdMs: clampNum(sampling.tail?.slowThresholdMs, 0, 6 * MS_PER_HOUR, 5_000),
        residualKeepRatio: clampNum(sampling.tail?.residualKeepRatio, 0, 1, 0.05),
        keepPerMinuteCap: clampInt(sampling.tail?.keepPerMinuteCap, 10, 100_000, 600),
      },
    },
    rollups: {
      maxBufferedSamples: clampInt(rollups.maxBufferedSamples, 100, 1_000_000, 20_000),
      maxSeries: clampInt(rollups.maxSeries, 10, 100_000, 2_000),
      sketchCap: clampInt(rollups.sketchCap, 16, 65_536, 512),
    },
    slo: {
      armingMs: clampNum(slo.armingMs, 10_000, MS_PER_DAY, 5 * MS_PER_MINUTE),
      breachMs: clampNum(slo.breachMs, 30_000, 7 * MS_PER_DAY, 15 * MS_PER_MINUTE),
      recoveryMs: clampNum(slo.recoveryMs, 10_000, MS_PER_DAY, 10 * MS_PER_MINUTE),
      ackTtlMs: clampNum(slo.ackTtlMs, MS_PER_MINUTE, 30 * MS_PER_DAY, 8 * MS_PER_HOUR),
      recoveryFactor: clampNum(slo.recoveryFactor, 0.05, 1, 0.5),
      tickMs: clampNum(slo.tickMs, 1_000, 15 * MS_PER_MINUTE, 30_000),
    },
  });
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
    Object.freeze(value);
  }
  return value;
}

export { MS_PER_MINUTE, MS_PER_HOUR, MS_PER_DAY };
