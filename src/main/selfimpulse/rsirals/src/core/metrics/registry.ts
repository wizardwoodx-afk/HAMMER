/**
 * Metrics registry: counters, gauges, histograms and timers with
 * label-based series, snapshot export and Prometheus text exposition.
 * Used by telemetry (infra) and every layer for run-level accounting.
 */
import type { Clock } from '../utils/clock.js';

/** Metric kinds. */
export type MetricKind = 'counter' | 'gauge' | 'histogram';

/** A labeled series key (labels sorted for canonical naming). */
export interface SeriesKey {
  name: string;
  labels: Record<string, string>;
}

/** Canonical serialization of a series key. */
export function seriesId(key: SeriesKey): string {
  const labels = Object.entries(key.labels)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}="${escapeLabel(v)}"`)
    .join(',');
  return labels.length > 0 ? `${key.name}{${labels}}` : key.name;
}

function escapeLabel(v: string): string {
  return v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

/** Counter state. */
interface CounterSeries {
  kind: 'counter';
  value: number;
  help?: string;
}
/** Gauge state. */
interface GaugeSeries {
  kind: 'gauge';
  value: number;
  help?: string;
}
/** Histogram state (pre-bucketed). */
interface HistogramSeries {
  kind: 'histogram';
  buckets: readonly number[];
  counts: number[];
  sum: number;
  count: number;
  help?: string;
}
type Series = CounterSeries | GaugeSeries | HistogramSeries;

/** Snapshot row for export. */
export interface MetricSnapshotRow {
  id: string;
  name: string;
  labels: Record<string, string>;
  kind: MetricKind;
  value?: number;
  count?: number;
  sum?: number;
  buckets?: Array<{ le: number; count: number }>;
  help?: string;
}

/** Default histogram buckets (milliseconds). */
export const DEFAULT_HISTOGRAM_BUCKETS = [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000];

/**
 * Central metrics registry. All layer modules log metrics through this;
 * export via `snapshot()` (JSON) or `prometheus()` (text exposition format).
 */
export class MetricsRegistry {
  private series = new Map<string, Series>();
  private readonly buckets: readonly number[];

  constructor(opts: { histogramBuckets?: readonly number[] } = {}) {
    this.buckets = opts.histogramBuckets ?? DEFAULT_HISTOGRAM_BUCKETS;
  }

  private ensure(key: SeriesKey): Series {
    const id = seriesId(key);
    let s = this.series.get(id);
    if (!s) {
      s = { kind: 'counter', value: 0 } as Series;
      this.series.set(id, s);
    }
    return s;
  }

  /** Increment a counter by `delta` (default 1). Negative deltas allowed for corrections. */
  inc(name: string, labels: Record<string, string> = {}, delta = 1, help?: string): void {
    const s = this.ensure({ name, labels });
    if (s.kind !== 'counter') return; // type conflict: first writer wins
    s.value += delta;
    if (help) s.help = help;
  }

  /** Set a gauge to an absolute value. */
  setGauge(name: string, value: number, labels: Record<string, string> = {}, help?: string): void {
    const id = seriesId({ name, labels });
    const s = this.series.get(id);
    if (s && s.kind === 'gauge') {
      s.value = value;
      if (help) s.help = help;
    } else if (!s) {
      this.series.set(id, { kind: 'gauge', value, help });
    }
  }

  /** Observe a value into a histogram. */
  observe(name: string, value: number, labels: Record<string, string> = {}, help?: string): void {
    const id = seriesId({ name, labels });
    let s = this.series.get(id);
    if (!s || s.kind !== 'histogram') {
      s = {
        kind: 'histogram',
        buckets: this.buckets,
        counts: new Array(this.buckets.length).fill(0),
        sum: 0,
        count: 0,
        help,
      };
      this.series.set(id, s);
    }
    if (s.kind !== 'histogram') return;
    s.sum += value;
    s.count++;
    for (let i = 0; i < s.buckets.length; i++) {
      if (value <= s.buckets[i]!) s.counts[i]!++;
    }
  }

  /** Time an async operation into a histogram (ms). Returns fn's result. */
  async time<T>(name: string, labels: Record<string, string>, fn: () => Promise<T>, clock?: Clock): Promise<T> {
    const start = clock ? clock.monotonic() : performance.now();
    try {
      return await fn();
    } finally {
      const end = clock ? clock.monotonic() : performance.now();
      this.observe(name, end - start, labels);
    }
  }

  /** Clear all series. */
  reset(): void {
    this.series.clear();
  }

  /** Number of series. */
  get size(): number {
    return this.series.size;
  }

  /** JSON snapshot of all series. */
  snapshot(): MetricSnapshotRow[] {
    const rows: MetricSnapshotRow[] = [];
    for (const [id, s] of this.series) {
      const { name, labels } = parseSeriesId(id);
      const base = { id, name, labels, help: s.help };
      if (s.kind === 'counter') rows.push({ ...base, kind: 'counter', value: s.value });
      else if (s.kind === 'gauge') rows.push({ ...base, kind: 'gauge', value: s.value });
      else
        rows.push({
          ...base,
          kind: 'histogram',
          count: s.count,
          sum: s.sum,
          buckets: s.buckets.map((le, i) => ({ le, count: s.counts[i]! })),
        });
    }
    return rows;
  }

  /** Prometheus text exposition format. */
  prometheus(): string {
    const lines: string[] = [];
    for (const [id, s] of this.series) {
      const { name, labels } = parseSeriesId(id);
      const labelStr = Object.entries(labels).map(([k, v]) => `${k}="${escapeLabel(v)}"`).join(',');
      const withLabels = (metric: string) => (labelStr.length > 0 ? `${metric}{${labelStr}}` : metric);
      if (s.help) lines.push(`# HELP ${name} ${s.help}`);
      if (s.kind === 'counter') {
        lines.push(`# TYPE ${name} counter`);
        lines.push(`${withLabels(name)} ${s.value}`);
      } else if (s.kind === 'gauge') {
        lines.push(`# TYPE ${name} gauge`);
        lines.push(`${withLabels(name)} ${s.value}`);
      } else {
        lines.push(`# TYPE ${name} histogram`);
        let cumulative = 0;
        s.buckets.forEach((le, i) => {
          cumulative = s.counts[i]!;
          lines.push(`${name}_bucket{${labelStr ? labelStr + ',' : ''}le="${le}"} ${cumulative}`);
        });
        lines.push(`${name}_bucket{${labelStr ? labelStr + ',' : ''}le="+Inf"} ${s.count}`);
        lines.push(`${withLabels(`${name}_sum`)} ${s.sum}`);
        lines.push(`${withLabels(`${name}_count`)} ${s.count}`);
      }
    }
    return lines.join('\n') + '\n';
  }
}

/** Inverse of seriesId: recover name + labels (for snapshots). */
export function parseSeriesId(id: string): { name: string; labels: Record<string, string> } {
  const brace = id.indexOf('{');
  if (brace < 0) return { name: id, labels: {} };
  const name = id.slice(0, brace);
  const inner = id.slice(brace + 1, id.length - 1);
  const labels: Record<string, string> = {};
  const re = /([A-Za-z_][A-Za-z0-9_]*)="((?:[^"\\]|\\.)*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(inner))) {
    labels[m[1]!] = m[2]!.replace(/\\(.)/g, '$1');
  }
  return { name, labels };
}
