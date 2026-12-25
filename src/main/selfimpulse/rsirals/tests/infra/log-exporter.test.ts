/** Log exporters: JSONL batching, OTLP-JSON payload shape, failure tolerance. */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { JsonlLogExporter, OtlpLogExporter, MultiLogExporter, SEVERITY_NUMBERS } from '../../src/infra/telemetry/log-exporter.js';

const rec = (over: Partial<Parameters<typeof OtlpLogExporter.prototype.buildPayload>[0][number]> = {}) => ({
  at: Date.UTC(2024, 0, 15, 10, 0, 0),
  severity: 'info' as const,
  message: 'hello log',
  scope: 'test',
  ...over,
});

describe('JsonlLogExporter', () => {
  it('batches appends to a JSONL file and flushes on shutdown', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-logexp-'));
    const file = path.join(dir, 'logs.jsonl');
    const exp = new JsonlLogExporter({ file, batchSize: 2 });
    await exp.export([rec({ message: 'one' }), rec({ message: 'two' }), rec({ message: 'three' })]);
    // batchSize=2 reached during export → whole batch flushed at once
    const afterAuto = readFileSync(file, 'utf8').trim().split('\n');
    expect(afterAuto.length).toBe(3);
    await exp.flush(); // no-op: buffer already empty
    const lines = readFileSync(file, 'utf8').trim().split('\n');
    expect(lines.length).toBe(3);
    const parsed = JSON.parse(lines[0]!) as { severity: string; message: string; at: number; scope?: string };
    expect(parsed.severity).toBe('info');
    expect(parsed.message).toBe('one');
    expect(parsed.at).toBe(Date.UTC(2024, 0, 15, 10, 0, 0));
    expect(parsed.scope).toBe('test');
    await exp.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('OtlpLogExporter', () => {
  it('posts OTLP-JSON resourceLogs with severity numbers and attributes', async () => {
    const posts: Array<{ url: string; body: unknown }> = [];
    const exp = new OtlpLogExporter({
      endpoint: 'http://collector:4318/v1/logs',
      batchSize: 1,
      fetchFn: (async (url: string, init?: RequestInit) => {
        posts.push({ url, body: JSON.parse(String(init?.body)) });
        return new Response('{}', { status: 200 });
      }) as typeof fetch,
      serviceName: 'rsirals-test',
    });
    await exp.export([
      rec({ severity: 'warn', message: 'careful', attributes: { runId: 'r1', attempts: 2, ok: true }, traceId: 'a'.repeat(32), spanId: 'b'.repeat(16) }),
    ]);
    await exp.flush();
    expect(posts.length).toBe(1);
    expect(posts[0]!.url).toBe('http://collector:4318/v1/logs');
    const rl = (posts[0]!.body as { resourceLogs: Array<Record<string, unknown>> }).resourceLogs;
    const resource = rl[0]!.resource as { attributes: Array<{ key: string; value: { stringValue?: string } }> };
    expect(resource.attributes[0]!.key).toBe('service.name');
    expect(resource.attributes[0]!.value.stringValue).toBe('rsirals-test');
    const log = ((rl[0]!.scopeLogs as Array<{ logRecords: Array<Record<string, unknown>> }>)[0]!.logRecords)[0]!;
    expect(log.severityNumber).toBe(SEVERITY_NUMBERS.warn);
    expect(log.severityText).toBe('warn');
    expect((log.body as { stringValue: string }).stringValue).toBe('careful');
    expect(log.timeUnixNano).toBe(String(Date.UTC(2024, 0, 15, 10, 0, 0) * 1_000_000));
    const attrs = log.attributes as Array<{ key: string; value: Record<string, unknown> }>;
    expect(attrs.find((a) => a.key === 'attempts')!.value).toEqual({ intValue: 2 });
    expect(attrs.find((a) => a.key === 'ok')!.value).toEqual({ boolValue: true });
    expect(log.traceId).toBe('a'.repeat(32));
    expect(log.spanId).toBe('b'.repeat(16));
    expect(exp.lastError).toBeNull();
  });

  it('tolerates collector failures and records lastError', async () => {
    const exp = new OtlpLogExporter({
      endpoint: 'http://nowhere.invalid/v1/logs',
      fetchFn: (async () => {
        throw new Error('conn refused');
      }) as typeof fetch,
    });
    await exp.export([rec()]);
    await exp.flush();
    expect(exp.lastError).toContain('conn refused');
    // non-2xx also recorded
    const exp2 = new OtlpLogExporter({ endpoint: 'http://x/v1/logs', fetchFn: (async () => new Response('', { status: 503 })) as typeof fetch });
    await exp2.export([rec()]);
    await exp2.flush();
    expect(exp2.lastError).toContain('503');
    await exp.shutdown();
    await exp2.shutdown();
  });
});

describe('MultiLogExporter', () => {
  it('fans out to all exporters', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-logmulti-'));
    const a = new JsonlLogExporter({ file: path.join(dir, 'a.jsonl') });
    const b = new JsonlLogExporter({ file: path.join(dir, 'b.jsonl') });
    const multi = new MultiLogExporter([a, b]);
    await multi.export([rec({ message: 'fan' })]);
    await multi.flush();
    expect(readFileSync(path.join(dir, 'a.jsonl'), 'utf8')).toContain('fan');
    expect(readFileSync(path.join(dir, 'b.jsonl'), 'utf8')).toContain('fan');
    await multi.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });
});
