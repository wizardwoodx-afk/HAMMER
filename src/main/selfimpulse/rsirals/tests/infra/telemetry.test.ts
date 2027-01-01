/** Tracing context propagation, span lifecycle, exporters (JSONL + OTLP stub). */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Tracer, parseTraceparent, formatTraceparent } from '../../src/infra/telemetry/tracing.js';
import { JsonlSpanExporter, OtlpSpanExporter, MultiSpanExporter } from '../../src/infra/telemetry/exporters.js';
import { MetricsBridge } from '../../src/infra/telemetry/metrics-bridge.js';
import { MetricsRegistry } from '../../src/core/metrics/index.js';

describe('trace context', () => {
  it('parses and formats W3C traceparent', () => {
    const tp = formatTraceparent('a'.repeat(32), 'b'.repeat(16), true);
    expect(tp).toBe(`00-${'a'.repeat(32)}-${'b'.repeat(16)}-01`);
    const parsed = parseTraceparent(tp);
    expect(parsed).toEqual({ traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), sampled: true });
    expect(parseTraceparent('garbage')).toBeNull();
    expect(parseTraceparent(`00-${'z'.repeat(32)}-${'b'.repeat(16)}-01`)).toBeNull();
  });
});

describe('Tracer', () => {
  it('lifecycle: attributes, events, error status, child propagation', async () => {
    const tracer = new Tracer();
    const root = tracer.startSpan('root.span', { kind: 'server', attributes: { layer: 'l1' } });
    const child = tracer.child('child.span', root, { kind: 'client' });
    child.addEvent('retry', { attempt: 2 });
    child.markOk();
    const childData = child.end();
    expect(childData.traceId).toBe(root.traceId);
    expect(childData.parentSpanId).toBe(root.spanId);
    expect(childData.events[0]!.name).toBe('retry');
    const thrown = await tracer
      .withSpan('failing', {}, async () => {
        throw new Error('kapow');
      })
      .catch((e) => e);
    expect(thrown.message).toBe('kapow');
    root.markError('failed');
    const rootData = root.end();
    expect(rootData.status.code).toBe('error');
    expect(rootData.attributes.layer).toBe('l1');
    expect(rootData.durationMs).toBeGreaterThanOrEqual(0);
    expect(tracer.endedSpans().length).toBe(3);
    // ending twice is idempotent
    expect(root.end().spanId).toBe(rootData.spanId);
  });

  it('withSpan marks ok on success', async () => {
    const tracer = new Tracer();
    const out = await tracer.withSpan('ok.span', {}, async (span) => {
      span.setAttribute('x', 1);
      return 42;
    });
    expect(out).toBe(42);
    const span = tracer.endedSpans().find((s) => s.name === 'ok.span')!;
    expect(span.status.code).toBe('ok');
    expect(span.attributes.x).toBe(1);
  });
});

describe('exporters', () => {
  it('JSONL exporter appends spans to file with batching', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-tel-'));
    const file = path.join(dir, 'traces.jsonl');
    const exporter = new JsonlSpanExporter({ file, batchSize: 2 });
    const tracer = new Tracer({ exporter: (s) => void exporter.export([s]) });
    tracer.startSpan('s1', {}).end();
    tracer.startSpan('s2', {}).end();
    tracer.startSpan('s3', {}).end(); // triggers flush at batchSize=2
    await exporter.flush();
    const lines = readFileSync(file, 'utf8').trim().split('\n');
    expect(lines.length).toBe(3);
    const parsed = JSON.parse(lines[0]!) as { name: string };
    expect(parsed.name).toBe('s1');
    await exporter.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });

  it('OTLP stub posts resourceSpans JSON and tolerates failures', async () => {
    const posts: Array<{ url: string; body: unknown }> = [];
    const exporter = new OtlpSpanExporter({
      endpoint: 'http://collector:4318/v1/traces',
      batchSize: 1,
      fetchFn: (async (url: string, init?: RequestInit) => {
        posts.push({ url, body: JSON.parse(String(init?.body)) });
        return new Response('{}', { status: 200 });
      }) as typeof fetch,
    });
    const tracer = new Tracer({ exporter: (s) => void exporter.export([s]) });
    tracer.startSpan('span-a', { attributes: { k: 'v', n: 2, b: true } }).end();
    await exporter.flush();
    expect(posts.length).toBe(1);
    const rs = (posts[0]!.body as { resourceSpans: Array<{ scopeSpans: Array<{ spans: Array<Record<string, unknown>> }> }> }).resourceSpans;
    const span = rs[0]!.scopeSpans[0]!.spans[0]!;
    expect(span.name).toBe('span-a');
    expect(span.startTimeUnixNano).toBeDefined();
    expect(((span.status as { code: number }).code)).toBe(1);
    // failure tolerated: lastError recorded, not thrown
    const failing = new OtlpSpanExporter({
      endpoint: 'http://nowhere.invalid/traces',
      fetchFn: (async () => {
        throw new Error('conn refused');
      }) as typeof fetch,
    });
    const tracer2 = new Tracer({ exporter: (s) => void failing.export([s]) });
    tracer2.startSpan('x', {}).end();
    await failing.flush();
    expect(failing.lastError).toContain('conn refused');
    await exporter.shutdown();
    await failing.shutdown();
  });

  it('MultiSpanExporter fans out', async () => {
    const a: string[] = [];
    const b: string[] = [];
    const multi = new MultiSpanExporter([
      { export: async (s) => void a.push(s[0]!.name), shutdown: async () => undefined },
      { export: async (s) => void b.push(s[0]!.name), shutdown: async () => undefined },
    ]);
    await multi.export([{ name: 'fan' } as never]);
    expect(a).toEqual(['fan']);
    expect(b).toEqual(['fan']);
  });
});

describe('MetricsBridge', () => {
  it('records model/tool/spend series into the registry snapshot', () => {
    const bridge = new MetricsBridge({ registry: new MetricsRegistry(), defaultLabels: { runId: 'r1' } });
    bridge.recordModelCall({ client: 'c1', provider: 'fake', model: 'm', inputTokens: 10, outputTokens: 5, costUsd: 0.001, latencyMs: 12 });
    bridge.recordToolCall({ name: 'fs.read_file', ok: true, durationMs: 3 });
    bridge.recordLayerSpend('l2', 0.25);
    bridge.recordTraining({ reward: 0.8, kl: 0.01, loss: 0.3, step: 7 });
    const rows = bridge.snapshot();
    const names = rows.map((r) => r.name);
    expect(names).toContain('rsirals_model_calls_total');
    expect(names).toContain('rsirals_model_latency_ms');
    expect(names).toContain('rsirals_layer_spend_usd');
    expect(rows.every((r) => r.labels['runId'] === 'r1' || r.name === 'rsirals_model_latency_ms')).toBe(true);
    expect(bridge.prometheus()).toContain('rsirals_model_calls_total');
  });
});
