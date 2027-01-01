/**
 * @cowork/engine — skillforge: rolling metrics and leaderboards.
 *
 * Numeric primitives for per-skill statistics: EWMA latency, a bounded sample
 * ring for percentiles, Laplace-smoothed success rate and exponential recency
 * decay. The leaderboard blends usage, smoothed success, latency and recency
 * with named frozen weights and returns the score so ranking is explainable.
 * All inputs are explicit values; no storage or clock access lives here.
 */

import type { LeaderboardEntry, SkillStats } from "./types";
import { DEFAULT_SKILLFORGE_CONFIG, MS_PER_DAY, type SkillForgeConfig } from "./config";

/** Laplace smoothing strength for success rates. */
export const LAPLACE_ALPHA = 1;

/** Leaderboard blend weights (documented, frozen). */
export const LEADERBOARD_WEIGHTS = Object.freeze({
  usage: 0.4,
  successRate: 0.3,
  latency: 0.15,
  recency: 0.15,
} as const);

/** Laplace-smoothed success rate in [0, 1]. */
export function smoothedSuccessRate(successCount: number, failureCount: number): number {
  const successes = Math.max(0, successCount);
  const failures = Math.max(0, failureCount);
  return (successes + LAPLACE_ALPHA) / (successes + failures + 2 * LAPLACE_ALPHA);
}

/** Fold one latency sample into an EWMA. The first sample seeds the average. */
export function ewmaFold(previous: number | null, sample: number, alpha: number): number {
  if (!Number.isFinite(sample)) return previous ?? 0;
  if (previous === null || !Number.isFinite(previous)) return sample;
  return alpha * sample + (1 - alpha) * previous;
}

/** Insert into a bounded ring, dropping the oldest entries (FIFO). */
export function pushSample(samples: readonly number[], sample: number, cap: number): readonly number[] {
  const next = [...samples, sample];
  return next.length > cap ? next.slice(next.length - cap) : next;
}

/** Nearest-rank percentile of a sample set; 0 for empty sets. */
export function percentile(samples: readonly number[], p: number): number {
  if (samples.length === 0) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  const clamped = Math.min(1, Math.max(0, p));
  const rank = Math.ceil(clamped * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))] ?? 0;
}

/** Arithmetic mean; 0 for empty sets. */
export function mean(samples: readonly number[]): number {
  if (samples.length === 0) return 0;
  return samples.reduce((total, sample) => total + sample, 0) / samples.length;
}

/** Exponential time-decay weight in [0, 1]. */
export function recencyWeight(ageDays: number, halfLifeDays: number): number {
  if (!Number.isFinite(ageDays) || ageDays < 0) return 0;
  if (halfLifeDays <= 0) return 1;
  return Math.pow(0.5, ageDays / halfLifeDays);
}

/** Clamp a rate into [0, 1] with 3-decimal quantization. */
export function quantizeRate(value: number): number {
  return Number.isFinite(value) ? Math.round(Math.min(1, Math.max(0, value)) * 1000) / 1000 : 0;
}

/** Leaderboard sort keys. */
export type LeaderboardSortBy = "score" | "uses" | "successRate" | "latency" | "trend";

/** Leaderboard query. */
export interface LeaderboardQuery {
  readonly sortBy?: LeaderboardSortBy;
  readonly windowDays?: number;
  readonly limit?: number;
  readonly minUses?: number;
}

/** Blended score in [0, 1] with an explained combination of four signals. */
export function blendedScore(
  stats: SkillStats,
  windowUses: number,
  windowDays: number,
  now: number,
): number {
  const usageMass =
    Math.log1p(Math.max(0, windowUses)) / Math.log1p(Math.max(1, windowDays * 10));
  const success = smoothedSuccessRate(stats.successCount, stats.failureCount);
  const latencyScore = stats.latencyEwmaMs > 0
    ? Math.min(1, 30_000 / Math.max(1, stats.latencyEwmaMs))
    : 0.5;
  const ageDays = stats.lastUsedAt === null ? Number.POSITIVE_INFINITY : (now - stats.lastUsedAt) / MS_PER_DAY;
  const recency = stats.lastUsedAt === null ? 0 : recencyWeight(ageDays, 30);
  return round3(
    LEADERBOARD_WEIGHTS.usage * quantizeRate(usageMass) +
      LEADERBOARD_WEIGHTS.successRate * success +
      LEADERBOARD_WEIGHTS.latency * latencyScore +
      LEADERBOARD_WEIGHTS.recency * recency,
  );
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Rank skills into a leaderboard. The caller supplies each skill's windowed
 * usage count; the injected clock makes recency deterministic.
 */
export function leaderboard(
  stats: readonly SkillStats[],
  windowUses: Readonly<Record<string, number>>,
  query: LeaderboardQuery,
  now: number,
  config: SkillForgeConfig = DEFAULT_SKILLFORGE_CONFIG,
): readonly LeaderboardEntry[] {
  const sortBy = query.sortBy ?? "score";
  const limit = Math.min(100, Math.max(1, Math.round(query.limit ?? 20)));
  const windowDays = Math.min(365, Math.max(1, Math.round(query.windowDays ?? config.metricsWindowDays)));
  const minUses = Math.max(0, query.minUses ?? 0);
  const entries = stats
    .filter((entry) => entry.uses >= minUses)
    .map((entry) => ({
      rank: 0,
      skillId: entry.skillId,
      name: entry.name,
      title: entry.name,
      version: entry.version,
      score: blendedScore(entry, windowUses[entry.skillId] ?? 0, windowDays, now),
      stats: entry,
    }));

  entries.sort((a, b) => {
    switch (sortBy) {
      case "uses":
        return b.stats.uses - a.stats.uses || a.name.localeCompare(b.name);
      case "successRate":
        return b.stats.successRate - a.stats.successRate || b.stats.uses - a.stats.uses;
      case "latency":
        return (a.stats.latencyEwmaMs || Number.MAX_SAFE_INTEGER) - (b.stats.latencyEwmaMs || Number.MAX_SAFE_INTEGER);
      case "trend":
        return b.stats.windowUses - a.stats.windowUses || b.stats.uses - a.stats.uses;
      case "score":
      default:
        return b.score - a.score || b.stats.uses - a.stats.uses;
    }
  });
  return entries.slice(0, limit).map((entry, index) => ({ ...entry, rank: index + 1 }));
}
