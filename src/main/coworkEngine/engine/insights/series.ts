// Bucketed metric series over recorded activity facts.
//
// The grid is UTC-anchored and zero-filled: every bucket between the range
// edges exists, so a chart never sees holes. A range that would emit more
// buckets than the configured cap is downsampled by the smallest integer
// merge factor that fits, with the grid re-anchored to keep starts stable.

import {
  BUCKET_MS,
  METRIC_TABLE,
  bucketStartOf,
  microsToUsd,
  normalizeRange,
  type ActivityFact,
  type BucketSize,
  type InsightsConfig,
  type Millis,
  type SeriesMetric,
} from './types';

export interface BucketSlot {
  readonly start: Millis;
  readonly end: Millis;
}

export interface BucketGrid {
  readonly slots: readonly BucketSlot[];
  readonly width: number;
  readonly merged: number;
}

/**
 * Compute the bucket grid covering `[from, to]`. The first bucket contains
 * `from`; buckets advance by the (possibly merged) width until one contains
 * `to`. Slots are ascending, contiguous and non-overlapping.
 */
export function bucketGrid(
  from: Millis,
  to: Millis,
  bucket: BucketSize,
  maxPoints: number,
): BucketGrid {
  const base = BUCKET_MS[bucket];
  const cap = Math.max(1, maxPoints);
  const rawCount = Math.max(1, Math.ceil((to - from + 1) / base));
  let merge = 1;
  if (rawCount > cap) merge = Math.ceil(rawCount / cap);
  const width = base * merge;
  const anchor = Math.floor(from / width) * width;
  const slots: BucketSlot[] = [];
  for (let start = anchor; start <= to; start += width) {
    slots.push({ start, end: start + width });
    if (slots.length > cap) break;
  }
  return { slots, width, merged: merge };
}

/** True when slots are contiguous and each has a positive width. */
export function gridIsContiguous(slots: readonly BucketSlot[]): boolean {
  for (let i = 1; i < slots.length; i++) {
    const prev = slots[i - 1];
    const cur = slots[i];
    if (prev === undefined || cur === undefined || cur.start !== prev.end) return false;
  }
  return slots.every((slot) => slot.end > slot.start);
}

/** Convert accumulated micros into USD only for cost metrics. */
export function finalizeBucketValue(metric: SeriesMetric, accumulated: number): number {
  return METRIC_TABLE[metric].aggregate === 'sum_cost'
    ? microsToUsd(accumulated)
    : accumulated;
}

export interface SeriesPoint {
  readonly t: Millis;
  readonly value: number;
}

/**
 * Build a zero-filled, downsampled series from a fact array. Facts outside
 * the normalized range, or of a kind that does not feed the metric, are
 * ignored. Cost values are converted from micros exactly once, at the end.
 */
export function buildSeries(
  metric: SeriesMetric,
  facts: readonly ActivityFact[],
  range: { readonly from: Millis; readonly to: Millis } | undefined,
  bucket: BucketSize,
  config: Readonly<InsightsConfig>,
  now: Millis,
): readonly SeriesPoint[] {
  const resolved = normalizeRange(range, now, config);
  const meta = METRIC_TABLE[metric];
  const { slots, width } = bucketGrid(
    resolved.from,
    resolved.to,
    bucket,
    config.maxSeriesPoints,
  );
  const sums = new Array<number>(slots.length).fill(0);
  const firstStart = slots[0]?.start ?? 0;
  for (const fact of facts) {
    if (fact.ts < resolved.from || fact.ts > resolved.to) continue;
    if (!meta.kinds.includes(fact.kind)) continue;
    const index = Math.floor((fact.ts - firstStart) / width);
    if (index < 0 || index >= sums.length) continue;
    let contribution = 1;
    if (meta.aggregate === 'sum_tokens') {
      contribution = fact.inputTokens + fact.outputTokens;
    } else if (meta.aggregate === 'sum_cost') {
      contribution = fact.costUsdMicros;
    }
    sums[index] = (sums[index] ?? 0) + contribution;
  }
  return Object.freeze(
    slots.map((slot, index) => ({
      t: slot.start,
      value: finalizeBucketValue(metric, sums[index] ?? 0),
    })),
  );
}

/** Single aggregate of one metric over a closed millisecond window. */
export function aggregateMetric(
  metric: SeriesMetric,
  facts: readonly ActivityFact[],
  from: Millis,
  to: Millis,
): number {
  const meta = METRIC_TABLE[metric];
  let sum = 0;
  for (const fact of facts) {
    if (fact.ts < from || fact.ts > to) continue;
    if (!meta.kinds.includes(fact.kind)) continue;
    if (meta.aggregate === 'sum_tokens') sum += fact.inputTokens + fact.outputTokens;
    else if (meta.aggregate === 'sum_cost') sum += fact.costUsdMicros;
    else sum += 1;
  }
  return meta.aggregate === 'sum_cost' ? microsToUsd(sum) : sum;
}

/** The bucket start function for a size, re-exported as the single seam. */
export const bucketStartFor: (at: Millis, bucket: BucketSize) => Millis = bucketStartOf;
