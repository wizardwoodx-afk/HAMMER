/**
 * Metric rollups over a downsample tier pyramid.
 *
 *   raw (1m windows) -> 5m -> 1h -> 6h
 *
 * Samples enter a bounded buffer and land in raw windows on `flush`. Every
 * window carries count/sum/min/max plus a quantile sketch, so p50/p95/p99 and
 * SLO badness fractions survive aggregation without raw samples. Queries pick
 * the coarsest tier that still yields at least four buckets, or honour an
 * explicit tier. A series is a metric name plus an exact label map; a query
 * without labels merges every series of that metric per window.
 */

import type {
  MetricLabels,
  MetricWindowRecord,
  Millis,
  RollupBucket,
  RollupQuery,
  RollupQueryResult,
  RollupSample,
  RollupTier,
  RollupWindowStats,
} from "./types";
import { ROLLUP_TIERS } from "./types";
import { QuantileSketch } from "./digest";
import {
  bucketCount,
  bucketStart,
  finalizeAccumulator,
  emptyAccumulator,
  resolveTier,
  sourceBucketsPerTarget,
  tierWindowMs,
} from "./windows";

/** Result of a buffer flush. */
export interface FlushReport {
  readonly at: Millis;
  readonly samplesFlushed: number;
  readonly windowsWritten: number;
  readonly seriesFlushed: number;
}

/** Result of a downsample pass. */
export interface DownsampleReport {
  readonly at: Millis;
  readonly rawTo5m: number;
  readonly fiveMinTo1h: number;
  readonly hourTo6h: number;
  readonly seriesScanned: number;
}

/** Port for metric window persistence. */
export interface MetricWindowStore {
  loadMetricWindows(seriesKey: string, tier: RollupTier, from: Millis, to: Millis): readonly MetricWindowRecord[];
  loadMetricWindowsByMetric(name: string, tier: RollupTier, from: Millis, to: Millis): readonly MetricWindowRecord[];
  upsertMetricWindow(record: MetricWindowRecord): void;
  countSeries(): number;
  countWindowsByTier(): Readonly<Record<RollupTier, number>>;
}

/** Canonical series key: name plus sorted label pairs. */
export function metricSeriesKey(name: string, labels: MetricLabels): string {
  const entries = Object.entries(labels)
    .filter(([, value]) => value !== null && value !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (entries.length === 0) return name;
  return `${name}|${entries.map(([key, value]) => `${key}=${String(value)}`).join(",")}`;
}

/** In-memory metric window store. */
export function createMetricWindowStore(): MetricWindowStore {
  const windows = new Map<string, MetricWindowRecord>();
  const keyOf = (seriesKey: string, tier: RollupTier, start: Millis): string =>
    `${seriesKey}|${tier}|${start}`;
  const inRange = (record: MetricWindowRecord, from: Millis, to: Millis): boolean =>
    record.windowStart >= from && record.windowStart < to;

  return {
    loadMetricWindows(seriesKey, tier, from, to) {
      return [...windows.values()]
        .filter((record) => record.seriesKey === seriesKey && record.tier === tier && inRange(record, from, to))
        .sort((a, b) => a.windowStart - b.windowStart || a.seriesKey.localeCompare(b.seriesKey));
    },
    loadMetricWindowsByMetric(name, tier, from, to) {
      return [...windows.values()]
        .filter((record) => record.metric === name && record.tier === tier && inRange(record, from, to))
        .sort((a, b) => a.windowStart - b.windowStart || a.seriesKey.localeCompare(b.seriesKey));
    },
    upsertMetricWindow(record) {
      windows.set(keyOf(record.seriesKey, record.tier, record.windowStart), record);
    },
    countSeries() {
      return new Set([...windows.values()].map((record) => record.seriesKey)).size;
    },
    countWindowsByTier() {
      const counts: Record<RollupTier, number> = { raw: 0, "5m": 0, "1h": 0, "6h": 0 };
      for (const record of windows.values()) counts[record.tier] += 1;
      return counts;
    },
  };
}

interface BufferedSample {
  readonly name: string;
  readonly labels: MetricLabels;
  readonly value: number;
  readonly at: Millis;
}

/** Dependencies for a rollup engine. */
export interface RollupEngineDeps {
  readonly now: () => Millis;
  readonly store: MetricWindowStore;
  readonly config: {
    readonly maxBufferedSamples: number;
    readonly maxSeries: number;
    readonly sketchCap: number;
  };
}

/** Metrics rollup engine. */
export class MetricsRollupEngine {
  private readonly buffer = new Map<string, BufferedSample[]>();
  private readonly seriesSeen = new Map<string, Millis>();
  private lastFlushAt: Millis | null = null;
  private lastDownsampleAt: Millis | null = null;
  private totalIngested = 0;
  private totalFlushed = 0;

  constructor(private readonly deps: RollupEngineDeps) {}

  /** Buffer one sample. Invalid names and values are rejected. */
  ingest(sample: RollupSample): { ok: true; buffered: number } | { ok: false; error: string } {
    const name = sample.name.trim();
    if (name.length === 0 || name.length > 200) {
      return { ok: false, error: "metric name must be 1-200 chars" };
    }
    if (!Number.isFinite(sample.value)) {
      return { ok: false, error: "metric value must be finite" };
    }
    const labels = sanitizeLabels(sample.labels);
    const at = sample.at ?? this.deps.now();
    const key = metricSeriesKey(name, labels);
    const entry: BufferedSample = { name, labels, value: sample.value, at };
    const list = this.buffer.get(key);
    if (list === undefined) this.buffer.set(key, [entry]);
    else list.push(entry);

    this.seriesSeen.set(key, at);
    this.enforceSeriesLimit();
    this.totalIngested += 1;
    const bufferedTotal = this.bufferedCount();
    if (bufferedTotal >= this.deps.config.maxBufferedSamples) this.flush();
    return { ok: true, buffered: bufferedTotal };
  }

  /** Flush buffered samples into raw-tier windows. */
  flush(now?: Millis): FlushReport {
    const at = now ?? this.deps.now();
    const rawWindowMs = tierWindowMs("raw");
    let samplesFlushed = 0;
    let windowsWritten = 0;
    let seriesFlushed = 0;

    for (const [seriesKey, samples] of [...this.buffer.entries()]) {
      if (samples.length === 0) {
        this.buffer.delete(seriesKey);
        continue;
      }
      seriesFlushed += 1;
      samplesFlushed += samples.length;

      const byBucket = new Map<Millis, BufferedSample[]>();
      for (const sample of samples) {
        const start = bucketStart(sample.at, rawWindowMs);
        const list = byBucket.get(start);
        if (list === undefined) byBucket.set(start, [sample]);
        else list.push(sample);
      }

      for (const [windowStart, bucketSamples] of byBucket) {
        const existing = this.deps.store.loadMetricWindows(seriesKey, "raw", windowStart, windowStart + 1)[0];
        const sketch = existing !== undefined
          ? QuantileSketch.fromJSON(safeParse(existing.sketchJson), this.deps.config.sketchCap)
          : new QuantileSketch(this.deps.config.sketchCap);
        const acc = emptyAccumulator();
        if (existing !== undefined && existing.sampleCount > 0) {
          acc.count = existing.sampleCount;
          acc.sum = existing.sum;
          acc.min = existing.min;
          acc.max = existing.max;
        }
        for (const sample of bucketSamples) {
          sketch.add(sample.value);
          acc.count += 1;
          acc.sum += sample.value;
          if (sample.value < acc.min) acc.min = sample.value;
          if (sample.value > acc.max) acc.max = sample.value;
        }
        const stats = finalizeAccumulator(acc);
        this.deps.store.upsertMetricWindow({
          seriesKey,
          metric: bucketSamples[0]?.name ?? nameFromKey(seriesKey),
          labels: bucketSamples[0]?.labels ?? {},
          tier: "raw",
          windowMs: rawWindowMs,
          windowStart,
          sampleCount: stats.count,
          sum: stats.sum,
          min: stats.min,
          max: stats.max,
          sketchJson: JSON.stringify(sketch.toJSON()),
          updatedAt: at,
        });
        windowsWritten += 1;
      }
      this.buffer.delete(seriesKey);
    }

    this.lastFlushAt = at;
    this.totalFlushed += samplesFlushed;
    return { at, samplesFlushed, windowsWritten, seriesFlushed };
  }

  /** Query buckets at the selected tier. */
  query(request: RollupQuery): RollupQueryResult {
    const tier = resolveTier(request.tier, request.from, request.to);
    const windowMs = tierWindowMs(tier);
    const expectedBuckets = bucketCount(request.from, request.to, windowMs);
    const maxBuckets = request.maxBuckets ?? 500;
    const hasLabelFilter = request.labels !== undefined && Object.keys(request.labels).length > 0;
    const windows = hasLabelFilter
      ? this.deps.store.loadMetricWindows(
          metricSeriesKey(request.name, request.labels ?? {}),
          tier,
          request.from,
          request.to,
        )
      : this.deps.store.loadMetricWindowsByMetric(request.name, tier, request.from, request.to);

    if (windows.length === 0) return { buckets: [], tier, seriesMatched: 0 };

    const seriesMatched = new Set(windows.map((window) => window.seriesKey)).size;
    const byStart = new Map<Millis, MetricWindowRecord[]>();
    for (const window of windows) {
      const list = byStart.get(window.windowStart);
      if (list === undefined) byStart.set(window.windowStart, [window]);
      else list.push(window);
    }

    const buckets: RollupBucket[] = [];
    for (const [windowStart, group] of [...byStart.entries()].sort((a, b) => a[0] - b[0])) {
      if (buckets.length >= Math.min(maxBuckets, Math.max(1, expectedBuckets))) break;
      const stats = mergeWindowStats(group.map((window) => window));
      const sketch = mergeSketches(
        group.map((window) => QuantileSketch.fromJSON(safeParse(window.sketchJson), this.deps.config.sketchCap)),
        this.deps.config.sketchCap,
      );
      buckets.push({
        tier,
        windowStart,
        windowMs,
        count: stats.count,
        sum: stats.sum,
        min: stats.min,
        max: stats.max,
        avg: stats.avg,
        p50: sketch.quantile(0.5),
        p95: sketch.quantile(0.95),
        p99: sketch.quantile(0.99),
        labels: hasLabelFilter ? request.labels ?? {} : {},
      });
    }
    return { buckets, tier, seriesMatched };
  }

  /** Aggregate one series over a range with a named aggregation. */
  aggregate(
    selector: { readonly name: string; readonly labels?: MetricLabels },
    from: Millis,
    to: Millis,
    aggregation: "avg" | "p95" | "max" | "min" | "sum" | "count",
  ): number | null {
    const windows = this.loadWindowsForSelector(selector, from, to);
    if (windows.length === 0) return null;
    switch (aggregation) {
      case "avg": {
        const count = windows.reduce((sum, window) => sum + window.sampleCount, 0);
        const total = windows.reduce((sum, window) => sum + window.sum, 0);
        return count === 0 ? null : total / count;
      }
      case "p95": {
        const sketch = mergeSketches(
          windows.map((window) => QuantileSketch.fromJSON(safeParse(window.sketchJson), this.deps.config.sketchCap)),
          this.deps.config.sketchCap,
        );
        return sketch.quantile(0.95);
      }
      case "max": {
        const values = windows.filter((window) => window.sampleCount > 0).map((window) => window.max);
        return values.length === 0 ? null : Math.max(...values);
      }
      case "min": {
        const values = windows.filter((window) => window.sampleCount > 0).map((window) => window.min);
        return values.length === 0 ? null : Math.min(...values);
      }
      case "sum":
        return windows.reduce((sum, window) => sum + window.sum, 0);
      case "count":
        return windows.reduce((sum, window) => sum + window.sampleCount, 0);
      default: {
        const exhaustive: never = aggregation;
        void exhaustive;
        return null;
      }
    }
  }

  /** Total and bad events for one objective window, based on sketch fractions. */
  evaluateBadness(input: {
    readonly metric: { readonly name: string; readonly labels?: MetricLabels };
    readonly from: Millis;
    readonly to: Millis;
    readonly threshold: number;
    readonly comparison: "lte" | "gte";
  }): { totalEvents: number; badEvents: number; bucketCount: number } {
    const windows = this.loadWindowsForSelector(input.metric, input.from, input.to);
    let totalEvents = 0;
    let badEvents = 0;
    for (const window of windows) {
      const sketch = QuantileSketch.fromJSON(safeParse(window.sketchJson), this.deps.config.sketchCap);
      const badFraction = input.comparison === "gte"
        ? sketch.fractionAtOrAbove(input.threshold)
        : sketch.fractionAbove(input.threshold);
      totalEvents += window.sampleCount;
      badEvents += badFraction * window.sampleCount;
    }
    return { totalEvents, badEvents, bucketCount: windows.length };
  }

  /** Count-only read for error-ratio objectives. */
  countEvents(input: {
    readonly metric: { readonly name: string; readonly labels?: MetricLabels };
    readonly from: Millis;
    readonly to: Millis;
  }): { totalEvents: number; bucketCount: number } {
    const windows = this.loadWindowsForSelector(input.metric, input.from, input.to);
    return {
      totalEvents: windows.reduce((sum, window) => sum + window.sampleCount, 0),
      bucketCount: windows.length,
    };
  }

  /** Fold closed windows upward through the tier pyramid. */
  downsample(now?: Millis): DownsampleReport {
    const at = now ?? this.deps.now();
    const fold = (source: RollupTier, target: RollupTier): number =>
      this.foldTier(source, target, at);
    const rawTo5m = fold("raw", "5m");
    const fiveMinTo1h = fold("5m", "1h");
    const hourTo6h = fold("1h", "6h");
    this.lastDownsampleAt = at;
    return { at, rawTo5m, fiveMinTo1h, hourTo6h, seriesScanned: this.seriesSeen.size };
  }

  /** Fold one tier into the next coarser tier. */
  private foldTier(source: RollupTier, target: RollupTier, at: Millis): number {
    const perTarget = sourceBucketsPerTarget(source, target);
    if (perTarget <= 0) return 0;
    const targetMs = tierWindowMs(target);
    const foldBefore = bucketStart(at, targetMs) - 2 * targetMs;
    let written = 0;
    const knownSeries = [...this.seriesSeen.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([key]) => key);

    for (const seriesKey of knownSeries) {
      const sourceWindows = this.deps.store.loadMetricWindows(seriesKey, source, foldBefore, at);
      if (sourceWindows.length === 0) continue;
      const byTargetBucket = new Map<Millis, MetricWindowRecord[]>();
      for (const window of sourceWindows) {
        const targetStart = bucketStart(window.windowStart, targetMs);
        const list = byTargetBucket.get(targetStart);
        if (list === undefined) byTargetBucket.set(targetStart, [window]);
        else list.push(window);
      }
      for (const [targetStart, group] of byTargetBucket) {
        const sketch = mergeSketches(
          group.map((window) => QuantileSketch.fromJSON(safeParse(window.sketchJson), this.deps.config.sketchCap)),
          this.deps.config.sketchCap,
        );
        const stats = mergeWindowStats(group.map((window) => window));
        const first = group[0];
        this.deps.store.upsertMetricWindow({
          seriesKey,
          metric: first?.metric ?? nameFromKey(seriesKey),
          labels: first?.labels ?? {},
          tier: target,
          windowMs: targetMs,
          windowStart: targetStart,
          sampleCount: stats.count,
          sum: stats.sum,
          min: stats.min,
          max: stats.max,
          sketchJson: JSON.stringify(sketch.toJSON()),
          updatedAt: at,
        });
        written += 1;
      }
    }
    return written;
  }

  /** Number of buffered samples. */
  bufferedCount(): number {
    let count = 0;
    for (const list of this.buffer.values()) count += list.length;
    return count;
  }

  /** Engine diagnostics. */
  stats(): {
    series: number;
    bufferedSamples: number;
    windows: Readonly<Record<RollupTier, number>>;
    lastFlushAt: Millis | null;
    lastDownsampleAt: Millis | null;
    totalIngested: number;
    totalFlushed: number;
    sketchCap: number;
  } {
    return {
      series: this.deps.store.countSeries(),
      bufferedSamples: this.bufferedCount(),
      windows: this.deps.store.countWindowsByTier(),
      lastFlushAt: this.lastFlushAt,
      lastDownsampleAt: this.lastDownsampleAt,
      totalIngested: this.totalIngested,
      totalFlushed: this.totalFlushed,
      sketchCap: this.deps.config.sketchCap,
    };
  }

  /** Drop buffered samples without flushing. */
  discardBuffer(): number {
    const dropped = this.bufferedCount();
    this.buffer.clear();
    return dropped;
  }

  /** Load the finest tier that keeps a long range manageable. */
  private loadWindowsForSelector(
    metric: { readonly name: string; readonly labels?: MetricLabels },
    from: Millis,
    to: Millis,
  ): readonly MetricWindowRecord[] {
    const hasLabels = metric.labels !== undefined && Object.keys(metric.labels).length > 0;
    const spanMs = to - from;
    const tier: RollupTier = spanMs <= tierWindowMs("6h") ? "raw" : spanMs <= 7 * 86_400_000 ? "5m" : "1h";
    return hasLabels
      ? this.deps.store.loadMetricWindows(metricSeriesKey(metric.name, metric.labels ?? {}), tier, from, to)
      : this.deps.store.loadMetricWindowsByMetric(metric.name, tier, from, to);
  }

  /** Evict least-recently-seen series once over the cap. */
  private enforceSeriesLimit(): void {
    const maxSeries = this.deps.config.maxSeries;
    while (this.seriesSeen.size > maxSeries) {
      let oldestKey: string | null = null;
      let oldestAt = Number.POSITIVE_INFINITY;
      for (const [key, at] of this.seriesSeen) {
        if (at < oldestAt) {
          oldestAt = at;
          oldestKey = key;
        }
      }
      if (oldestKey === null) break;
      this.seriesSeen.delete(oldestKey);
      this.buffer.delete(oldestKey);
    }
  }
}

function safeParse(json: string): unknown {
  try {
    return JSON.parse(json) as unknown;
  } catch {
    return undefined;
  }
}

function nameFromKey(seriesKey: string): string {
  const bar = seriesKey.indexOf("|");
  return bar < 0 ? seriesKey : seriesKey.slice(0, bar);
}

/** Drop non-scalar labels and enforce a 16-label cap. */
function sanitizeLabels(labels: MetricLabels | undefined): MetricLabels {
  if (labels === undefined) return {};
  const out: Record<string, string | number | boolean> = {};
  let kept = 0;
  for (const [key, value] of Object.entries(labels)) {
    if (kept >= 16) break;
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      out[key.slice(0, 64)] = value;
      kept += 1;
    }
  }
  return out;
}

/** Merge raw window rows into aggregate stats. */
function mergeWindowStats(windows: readonly MetricWindowRecord[]): RollupWindowStats {
  const accumulator = emptyAccumulator();
  for (const window of windows) {
    accumulator.count += window.sampleCount;
    accumulator.sum += window.sum;
    if (window.sampleCount > 0) {
      if (window.min < accumulator.min) accumulator.min = window.min;
      if (window.max > accumulator.max) accumulator.max = window.max;
    }
  }
  return finalizeAccumulator(accumulator);
}

/** Merge sketches into one. */
function mergeSketches(sketches: readonly QuantileSketch[], cap: number): QuantileSketch {
  const merged = new QuantileSketch(cap);
  for (const sketch of sketches) merged.merge(sketch);
  return merged;
}

export { ROLLUP_TIERS };
