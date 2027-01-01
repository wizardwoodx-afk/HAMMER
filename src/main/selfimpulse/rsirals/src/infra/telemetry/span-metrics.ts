/**
 * Span metrics bridge: observes ended spans into the core MetricsRegistry —
 * duration histograms per span name, error counters per layer, and activity
 * counters per kind. This is the metrics half of the OpenTelemetry-style
 * collector (tracing -> metrics) inside the infra telemetry module.
 */
import type { MetricsRegistry } from '../../core/metrics/index.js';
import type { SpanData } from './tracing.js';

export interface SpanMetricsOptions {
  registry: MetricsRegistry;
  /** Metric name prefix (default 'rsirals'). */
  prefix?: string;
  /** Default labels merged into every observation. */
  defaultLabels?: Record<string, string>;
}

/**
 * SpanMetricsBridge: subscribe a callback to `Tracer` (or call `observe`
 * manually on each ended span) to feed histograms and counters.
 */
export class SpanMetricsBridge {
  private readonly registry: MetricsRegistry;
  private readonly prefix: string;
  private readonly defaults: Record<string, string>;
  private observed = 0;
  private errors = 0;

  constructor(opts: SpanMetricsOptions) {
    this.registry = opts.registry;
    this.prefix = opts.prefix ?? 'rsirals';
    this.defaults = opts.defaultLabels ?? {};
  }

  private labels(extra: Record<string, string> = {}): Record<string, string> {
    return { ...this.defaults, ...extra };
  }

  /** Observe one ended span. Safe to call repeatedly. */
  observe(span: SpanData): void {
    this.observed++;
    const labels = this.labels({
      span: span.name,
      kind: span.kind,
      status: span.status.code,
    });
    // duration histogram per span name+kind+status
    this.registry.observe(`${this.prefix}_span_duration_ms`, span.durationMs, labels);
    // activity counter per span kind
    this.registry.inc(`${this.prefix}_spans_total`, this.labels({ kind: span.kind }));
    if (span.status.code === 'error') {
      this.errors++;
      const layer = typeof span.attributes['layer'] === 'string' ? (span.attributes['layer'] as string) : 'unknown';
      this.registry.inc(`${this.prefix}_span_errors_total`, this.labels({ span: span.name, layer }));
    }
  }

  /** Stats snapshot for tests/health. */
  stats(): { observed: number; errors: number } {
    return { observed: this.observed, errors: this.errors };
  }
}
