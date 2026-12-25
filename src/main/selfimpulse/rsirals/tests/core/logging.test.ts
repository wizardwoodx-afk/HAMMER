/** Tests for structured logging: levels, children, trace ids, redaction, sinks. */
import { describe, expect, it } from 'vitest';
import { Logger, parseLogLevel } from '../../src/core/logging/logger.js';
import { MemorySink, PrettySink, JsonSink } from '../../src/core/logging/sinks.js';
import { redactValue, redactString, rulesFromSpec } from '../../src/core/logging/redact.js';
import { FakeClock, setClock, getClock } from '../../src/core/utils/clock.js';

describe('Logger', () => {
  it('respects level thresholds', () => {
    const sink = new MemorySink();
    const log = new Logger({ level: 'warn', sink });
    log.trace('t');
    log.debug('d');
    log.info('i');
    log.warn('w');
    log.error('e');
    expect(sink.records.map((r) => r.level)).toEqual(['warn', 'error']);
  });

  it('children nest names and merge fields', () => {
    const sink = new MemorySink();
    const log = new Logger({ sink, baseFields: { run: 'r1' } }).child('l2').child('rollout');
    log.info('started', { episodeId: 'e1' });
    const rec = sink.records[0]!;
    expect(rec.child).toBe('l2.rollout');
    expect(rec.fields).toEqual({ run: 'r1', episodeId: 'e1' });
  });

  it('propagates trace ids', () => {
    const sink = new MemorySink();
    new Logger({ sink }).withTraceId('trace-42').info('hello');
    expect(sink.records[0]!.traceId).toBe('trace-42');
  });

  it('serializes thrown values into record.error', () => {
    const sink = new MemorySink();
    const log = new Logger({ sink });
    log.error('failed', new TypeError('boom'));
    const rec = sink.records[0]!;
    expect(rec.error).toMatchObject({ name: 'TypeError', message: 'boom' });
    log.error('weird', 42);
    expect(sink.records[1]!.error).toMatchObject({ name: 'NonError', message: '42' });
  });

  it('setLevel and setSink mutate at runtime', () => {
    const s1 = new MemorySink();
    const s2 = new MemorySink();
    const log = new Logger({ level: 'error', sink: s1 });
    log.setLevel('trace');
    log.info('after-level-change'); // goes to s1
    expect(s1.records).toHaveLength(1);
    log.setSink(s2);
    log.info('after-sink-change');
    expect(s2.records).toHaveLength(1);
  });

  it('never throws from sinks', () => {
    const log = new Logger({ sink: { write() { throw new Error('sink down'); } } });
    expect(() => log.info('ok')).not.toThrow();
  });
});

describe('clock', () => {
  it('FakeClock advances and wakes sleepers in order', async () => {
    const c = new FakeClock();
    setClock(c);
    const order: string[] = [];
    const p1 = c.sleep(100).then(() => order.push('p1'));
    const p2 = c.sleep(50).then(() => order.push('p2'));
    expect(c.pendingSleepers()).toBe(2);
    c.advance(60);
    await p2;
    expect(order).toEqual(['p2']);
    c.advance(40);
    await p1;
    expect(order).toEqual(['p2', 'p1']);
    expect(c.now()).toBe(1_700_000_000_100);
    setClock(new FakeClock());
    expect(getClock().now()).toBe(1_700_000_000_000);
  });

  it('FakeClock sleep honors abort', async () => {
    const c = new FakeClock();
    const ac = new AbortController();
    const p = c.sleep(1000, ac.signal);
    ac.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('parseLogLevel is tolerant', () => {
    expect(parseLogLevel('WARN')).toBe('warn');
    expect(parseLogLevel(undefined)).toBe('info');
    expect(parseLogLevel('nonsense')).toBe('info');
  });
});

describe('redact', () => {
  it('masks sensitive keys recursively', () => {
    const out = redactValue({ user: { password: 'hunter2', name: 'ok' }, apiKey: 'sk-abc', list: [{ token: 'x' }] });
    expect(out).toEqual({ user: { password: '[REDACTED]', name: 'ok' }, apiKey: '[REDACTED]', list: [{ token: '[REDACTED]' }] });
  });

  it('masks patterns inside strings', () => {
    expect(redactString('contact a@b.com or sk-abcdefghij1234567890')).toBe('contact [EMAIL] or [API_KEY]');
    expect(redactString('Bearer abcdefghij123')).toBe('Bearer [REDACTED]');
    expect(redactString('call 555-123-4567')).not.toContain('555-123-4567');
  });

  it('supports custom rules', () => {
    const rules = rulesFromSpec({ keys: ['internalId'], patterns: [{ label: 'order', regex: 'ORD-\\d+' }] });
    const out = redactValue({ internalId: 'x', note: 'see ORD-1234' }, rules) as { internalId: string; note: string };
    expect(out.internalId).toBe('[REDACTED]');
    expect(out.note).toBe('see [ORDER]');
  });
});

describe('sinks', () => {
  it('JsonSink emits one JSON line per record with redaction', () => {
    const chunks: string[] = [];
    const sink = new JsonSink({ write: (s) => chunks.push(s) });
    sink.write({ level: 'info', message: 'm', timestamp: 0, fields: { apiKey: 'sk-x' }, child: undefined });
    const parsed = JSON.parse(chunks[0]!) as { fields: { apiKey: string } };
    expect(parsed.fields.apiKey).toBe('[REDACTED]');
    expect(chunks[0]!.endsWith('\n')).toBe(true);
  });

  it('PrettySink renders level, trace, child and fields', () => {
    const chunks: string[] = [];
    const sink = new PrettySink({ write: (s) => chunks.push(s) }, { colors: false });
    sink.write({ level: 'warn', message: 'careful', timestamp: Date.UTC(2024, 0, 1, 12, 0, 0), traceId: 't9', child: 'l1', fields: { a: 1 } });
    expect(chunks[0]).toContain('WARN');
    expect(chunks[0]).toContain('[t9]');
    expect(chunks[0]).toContain('(l1)');
    expect(chunks[0]).toContain('careful');
    expect(chunks[0]).toContain('"a":1');
  });

  it('MemorySink filters by level threshold', () => {
    const sink = new MemorySink();
    const log = new Logger({ level: 'trace', sink });
    log.debug('d');
    log.error('e');
    expect(sink.atLevel('error')).toHaveLength(1);
    expect(sink.atLevel('debug')).toHaveLength(2);
  });
});
