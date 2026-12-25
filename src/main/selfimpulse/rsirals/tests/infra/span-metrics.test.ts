/** SpanMetricsBridge: histograms, counters, error attribution. */
import { describe, expect, it } from 'vitest';
import { MetricsRegistry } from '../../src/core/metrics/index.js';
import { Tracer } from '../../src/infra/telemetry/tracing.js';
import { SpanMetricsBridge } from '../../src/infra/telemetry/span-metrics.js';

describe('SpanMetricsBridge', () => {
  it('records duration histograms, activity counters and error counters', () => {
    const registry = new MetricsRegistry();
    const bridge = new SpanMetricsBridge({ registry, defaultLabels: { runId: 'r1' } });
    const tracer = new Tracer();
    const ok = tracer.startSpan('l1.reflect', { kind: 'internal', attributes: { layer: 'l1' } });
    ok.markOk();
    bridge.observe(ok.end());
    const fail = tracer.startSpan('l2.train', { kind: 'internal', attributes: { layer: 'l2' } });
    fail.markError('boom');
    bridge.observe(fail.end());

    expect(bridge.stats()).toEqual({ observed: 2, errors: 1 });
    const rows = registry.snapshot();
    const names = rows.map((r) => r.name);
    expect(names).toContain('rsirals_span_duration_ms');
    expect(names).toContain('rsirals_spans_total');
    expect(names).toContain('rsirals_span_errors_total');
    const dur = rows.filter((r) => r.name === 'rsirals_span_duration_ms');
    expect(dur.every((r) => r.labels['runId'] === 'r1')).toBe(true);
    expect(dur.every((r) => r.labels['span'] === 'l1.reflect' || r.labels['span'] === 'l2.train')).toBe(true);
    const errRow = rows.find((r) => r.name === 'rsirals_span_errors_total')!;
    expect(errRow.labels['layer']).toBe('l2');
    expect(errRow.value).toBe(1);
  });

  it('works without tracer wiring (manual observation) and tolerates missing layer attr', () => {
    const registry = new MetricsRegistry();
    const bridge = new SpanMetricsBridge({ registry });
    const tracer = new Tracer();
    const span = tracer.startSpan('bare', { kind: 'client' });
    span.markOk();
    bridge.observe(span.end());
    expect(bridge.stats().observed).toBe(1);
    const err = registry.snapshot().find((r) => r.name === 'rsirals_span_errors_total');
    expect(err).toBeUndefined(); // status ok → no error counter
  });
});
