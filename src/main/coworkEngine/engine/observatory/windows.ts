/**
 * Fixed-window bucket grid for rollups and SLO evaluation.
 *
 * The time axis is divided into UTC-aligned buckets using integer floor
 * division. Tier widths are exact multiples of one another so a coarser tier
 * can be folded from whole finer buckets without remainder handling.
 */

import type { Millis, RollupTier } from "./types";
import { ROLLUP_TIERS } from "./types";

/** Width and minimum bucket count of one rollup tier. */
export interface RollupTierSpec {
  readonly id: RollupTier;
  readonly windowMs: number;
  readonly minBuckets: number;
}

/** Tiers, finest to coarsest. Each width is an exact multiple of the last. */
export const TIER_SPECS: readonly RollupTierSpec[] = Object.freeze([
  { id: "raw", windowMs: 60_000, minBuckets: 4 },
  { id: "5m", windowMs: 5 * 60_000, minBuckets: 4 },
  { id: "1h", windowMs: 60 * 60_000, minBuckets: 4 },
  { id: "6h", windowMs: 6 * 60 * 60_000, minBuckets: 3 },
]);

const TIER_INDEX: Readonly<Record<RollupTier, number>> = Object.freeze({
  raw: 0,
  "5m": 1,
  "1h": 2,
  "6h": 3,
});

/** Look up a tier's specification. */
export function tierSpec(tier: RollupTier): RollupTierSpec {
  return TIER_SPECS[TIER_INDEX[tier]] ?? TIER_SPECS[0];
}

/** Width in milliseconds of a tier. */
export function tierWindowMs(tier: RollupTier): number {
  return tierSpec(tier).windowMs;
}

/** True when tier `a` is coarser than tier `b`. */
export function isCoarserThan(a: RollupTier, b: RollupTier): boolean {
  return TIER_INDEX[a] > TIER_INDEX[b];
}

/** Floor `at` onto its bucket start. Negative timestamps remain valid. */
export function bucketStart(at: Millis, windowMs: number): Millis {
  return Math.floor(at / windowMs) * windowMs;
}

/** The bucket start strictly after the bucket containing `at`. */
export function nextBucketStart(bucketFrom: Millis, windowMs: number): Millis {
  return bucketFrom + windowMs;
}

/** Number of whole buckets spanning [from, to), clamped to zero. */
export function bucketCount(from: Millis, to: Millis, windowMs: number): number {
  if (to <= from) return 0;
  return Math.max(0, Math.ceil((to - from) / windowMs));
}

/** Iterate bucket starts covering [from, to), bounded by `maxBuckets`. */
export function iterateBuckets(
  from: Millis,
  to: Millis,
  windowMs: number,
  maxBuckets: number,
): readonly Millis[] {
  const starts: Millis[] = [];
  if (to <= from || maxBuckets <= 0) return starts;
  const first = bucketStart(from, windowMs);
  for (let start = first; start < to && starts.length < maxBuckets; start += windowMs) {
    starts.push(start);
  }
  return starts;
}

/** Trailing bucket starts at or before `now`, oldest first. */
export function trailingBucketStarts(
  now: Millis,
  windowMs: number,
  count: number,
): readonly Millis[] {
  if (count <= 0) return [];
  const lastStart = bucketStart(now, windowMs);
  const starts: Millis[] = [];
  for (let i = 0; i < count; i++) {
    starts.push(lastStart - i * windowMs);
  }
  return starts.reverse();
}

/** Coarsest tier whose buckets still produce at least its minimum count. */
export function pickTier(from: Millis, to: Millis): RollupTier {
  for (let i = TIER_SPECS.length - 1; i >= 1; i--) {
    const spec = TIER_SPECS[i];
    if (spec !== undefined && bucketCount(from, to, spec.windowMs) >= spec.minBuckets) {
      return spec.id;
    }
  }
  return "raw";
}

/** Resolve an explicit tier request, falling back to auto selection. */
export function resolveTier(requested: RollupTier | undefined, from: Millis, to: Millis): RollupTier {
  return requested ?? pickTier(from, to);
}

/** How many source buckets fold into one target bucket (0 if not a valid pair). */
export function sourceBucketsPerTarget(source: RollupTier, target: RollupTier): number {
  const sourceMs = tierWindowMs(source);
  const targetMs = tierWindowMs(target);
  if (targetMs < sourceMs || targetMs % sourceMs !== 0) return 0;
  return targetMs / sourceMs;
}

/** Composable accumulator for window statistics. */
export interface WindowAccumulator {
  count: number;
  sum: number;
  min: number;
  max: number;
}

/** Create an empty accumulator. */
export function emptyAccumulator(): WindowAccumulator {
  return { count: 0, sum: 0, min: Number.POSITIVE_INFINITY, max: Number.NEGATIVE_INFINITY };
}

/** Add one weighted value to an accumulator. */
export function accumulate(acc: WindowAccumulator, value: number, weight = 1): void {
  if (!Number.isFinite(value)) return;
  acc.count += weight;
  acc.sum += value * weight;
  if (value < acc.min) acc.min = value;
  if (value > acc.max) acc.max = value;
}

/** Merge one accumulator into another. */
export function mergeAccumulator(target: WindowAccumulator, other: WindowAccumulator): void {
  target.count += other.count;
  target.sum += other.sum;
  if (other.count > 0) {
    if (other.min < target.min) target.min = other.min;
    if (other.max > target.max) target.max = other.max;
  }
}

/** Finalize an accumulator; empty windows finalize to zeros. */
export function finalizeAccumulator(acc: WindowAccumulator): {
  count: number;
  sum: number;
  min: number;
  max: number;
  avg: number;
} {
  if (acc.count === 0) return { count: 0, sum: 0, min: 0, max: 0, avg: 0 };
  return { count: acc.count, sum: acc.sum, min: acc.min, max: acc.max, avg: acc.sum / acc.count };
}

/** Clamp a query range to a maximum span ending no later than `now`. */
export function normalizeRange(
  from: Millis | undefined,
  to: Millis | undefined,
  now: Millis,
  maxSpanMs: number,
): { from: Millis; to: Millis } {
  const resolvedTo = to !== undefined && Number.isFinite(to) ? to : now;
  const resolvedFrom = from !== undefined && Number.isFinite(from) ? from : resolvedTo - maxSpanMs;
  const cappedFrom = Math.max(resolvedFrom, resolvedTo - maxSpanMs);
  if (cappedFrom >= resolvedTo) return { from: resolvedTo, to: resolvedTo };
  return { from: cappedFrom, to: resolvedTo };
}

/** Midnight UTC of the day containing `at`. */
export function startOfUtcDay(at: Millis): Millis {
  return bucketStart(at, 86_400_000);
}

/** All tier ids in one array, in finest-to-coarsest order. */
export function allTiers(): readonly RollupTier[] {
  return ROLLUP_TIERS;
}
