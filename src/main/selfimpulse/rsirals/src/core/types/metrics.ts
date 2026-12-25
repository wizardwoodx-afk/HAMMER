/**
 * Telemetry metric types (OTel-shaped, no SDK import): counters, gauges,
 * histograms with explicit bucket specs. infra/telemetry maps these to OTLP.
 */
import { z } from 'zod';

/** Histogram bucket spec: linear or exponential boundaries. */
export const HistogramSpecSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('linear'), start: z.number(), width: z.number(), count: z.number().int().positive() }),
  z.object({ kind: z.literal('exponential'), start: z.number().positive(), factor: z.number().positive(), count: z.number().int().positive() }),
]);
export type HistogramSpec = z.infer<typeof HistogramSpecSchema>;

/** Metric descriptor. */
export const MetricDescriptorSchema = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_.]*$/, 'metric names are snake_case'),
  kind: z.enum(['counter', 'gauge', 'histogram']),
  unit: z.string().default('1'),
  description: z.string().max(2000).optional(),
  /** Histogram boundaries (histograms only). */
  histogram: HistogramSpecSchema.optional(),
});
export type MetricDescriptor = z.infer<typeof MetricDescriptorSchema>;

/** The metric vocabulary RSIRALS emits. */
export const METRIC_CATALOG: MetricDescriptor[] = [
  { name: 'rsirals.episodes.total', kind: 'counter', unit: '1', description: 'Episodes completed by outcome' },
  { name: 'rsirals.steps.total', kind: 'counter', unit: '1', description: 'Agent steps executed' },
  { name: 'rsirals.tool.calls.total', kind: 'counter', unit: '1', description: 'Tool calls by tool name' },
  { name: 'rsirals.episode.return', kind: 'histogram', unit: '1', description: 'Episode return distribution', histogram: { kind: 'linear', start: -1, width: 0.1, count: 21 } },
  { name: 'rsirals.step.latency', kind: 'histogram', unit: 'ms', description: 'Step wall-clock latency', histogram: { kind: 'exponential', start: 10, factor: 2, count: 12 } },
  { name: 'rsirals.tokens.total', kind: 'counter', unit: '1', description: 'Token usage (input+output)' },
  { name: 'rsirals.bus.dead_letters', kind: 'gauge', unit: '1', description: 'Current dead-letter queue depth' },
  { name: 'rsirals.policy.kl', kind: 'gauge', unit: '1', description: 'KL divergence at last policy update' },
  { name: 'rsirals.gate.pass_rate', kind: 'gauge', unit: '1', description: 'Latest benchmark gate pass rate' },
];

/** In-memory counter set (thread-safe by event-loop discipline). */
export class Counters {
  private readonly values = new Map<string, number>();

  /** Increment a counter by `delta` (default 1). */
  add(name: string, delta = 1): void {
    this.values.set(name, (this.values.get(name) ?? 0) + delta);
  }

  get(name: string): number {
    return this.values.get(name) ?? 0;
  }

  /** All non-zero counters as a snapshot. */
  snapshot(): Record<string, number> {
    return Object.fromEntries(this.values);
  }

  reset(): void {
    this.values.clear();
  }
}

/** Fixed-boundary histogram collector matching a HistogramSpec. */
/** Input accepted by Histogram: descriptor with optional defaulted fields. */
export type MetricDescriptorInput = Omit<MetricDescriptor, 'unit'> & { unit?: string };

export class Histogram {
  readonly descriptor: MetricDescriptor;
  private readonly buckets: number[];
  private totalCount = 0;
  private sum = 0;
  private min = Number.POSITIVE_INFINITY;
  private max = Number.NEGATIVE_INFINITY;

  constructor(descriptor: MetricDescriptorInput) {
    this.descriptor = { unit: '1', ...descriptor };
    this.buckets = new Array(boundaryCount(descriptor.histogram)).fill(0);
  }

  /** Record one observation. */
  observe(value: number): void {
    this.totalCount++;
    this.sum += value;
    this.min = Math.min(this.min, value);
    this.max = Math.max(this.max, value);
    const spec = this.descriptor.histogram;
    if (!spec) return;
    let idx: number;
    if (spec.kind === 'linear') {
      idx = Math.floor((value - spec.start) / spec.width);
    } else {
      idx = value <= 0 ? -1 : Math.floor(Math.log(value / spec.start) / Math.log(spec.factor));
    }
    if (idx >= 0 && idx < this.buckets.length) this.buckets[idx]!++;
    else if (idx >= this.buckets.length) this.buckets[this.buckets.length - 1]!++;
  }

  /** Snapshot: bucket counts + summary stats. */
  snapshot(): { name: string; counts: number[]; total: number; mean: number; min: number; max: number } {
    return {
      name: this.descriptor.name,
      counts: [...this.buckets],
      total: this.totalCount,
      mean: this.totalCount > 0 ? this.sum / this.totalCount : 0,
      min: Number.isFinite(this.min) ? this.min : 0,
      max: Number.isFinite(this.max) ? this.max : 0,
    };
  }

  get count(): number {
    return this.totalCount;
  }
}

function boundaryCount(spec: HistogramSpec | undefined): number {
  if (!spec) return 1;
  return spec.count;
}
