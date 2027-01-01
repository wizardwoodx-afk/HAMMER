/** Tests for the Result pattern and the typed error hierarchy. */
import { describe, expect, it } from 'vitest';
import {
  ok, err, toResult, fromThrow, unwrap, unwrapOr, mapResult, mapErr, andThen,
} from '../../src/core/errors/result.js';
import {
  RsiralsError, ConfigError, ValidationError, StoreError, ModelClientError,
  RewardError, SandboxError, PolicyViolationError, AuditError, EvolutionError,
  CancelledError, isRsiralsError, toRsiralsError, chainEventHash,
} from '../../src/core/errors/index.js';
import { sha256 } from '../../src/core/utils/crypto.js';

describe('Result', () => {
  it('ok/err discriminate', () => {
    const r = ok(5);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value).toBe(5);
    const e = err(new Error('bad'));
    expect(e.ok).toBe(false);
    if (!e.ok) expect(e.error.message).toBe('bad');
  });

  it('toResult catches rejections', async () => {
    const good = await toResult(async () => 1);
    expect(good).toEqual({ ok: true, value: 1 });
    const bad = await toResult(async () => {
      throw new ConfigError('nope');
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toBeInstanceOf(ConfigError);
  });

  it('fromThrow catches sync throws and maps errors', () => {
    const r = fromThrow(() => {
      throw 'string error';
    }, () => new ValidationError('mapped'));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toBe('mapped');
    expect(fromThrow(() => 3)).toEqual({ ok: true, value: 3 });
  });

  it('unwrap throws; unwrapOr defaults', () => {
    expect(unwrap(ok(7))).toBe(7);
    expect(() => unwrap(err(new Error('x')))).toThrow('x');
    expect(unwrapOr(err(new Error('x')), 9)).toBe(9);
  });

  it('map/mapErr/andThen chain', () => {
    expect(mapResult(ok(2), (v) => v * 2)).toEqual({ ok: true, value: 4 });
    expect(mapResult(err('e'), (v: number) => v)).toEqual({ ok: false, error: 'e' });
    expect(mapErr(err('e'), (e) => `wrapped:${e}`).ok).toBe(false);
    expect(andThen(ok(2), (v) => ok(v + 1))).toEqual({ ok: true, value: 3 });
    expect(andThen(err('e') as ReturnType<typeof err<string>>, () => ok(1)).ok).toBe(false);
  });
});

describe('error hierarchy', () => {
  it('all errors extend RsiralsError with stable codes', () => {
    const samples = [
      new ConfigError('c'), new ValidationError('v'), new StoreError('s'),
      new ModelClientError('m', { status: 429 }), new RewardError('r'),
      new SandboxError('sb'), new AuditError('a'), new EvolutionError('e'),
      new CancelledError(),
    ];
    for (const s of samples) {
      expect(s).toBeInstanceOf(RsiralsError);
      expect(s.code).toMatch(/^[A-Z_]+$/);
      expect(typeof s.retryable).toBe('boolean');
      expect(isRsiralsError(s)).toBe(true);
    }
  });

  it('ModelClientError retryability follows status', () => {
    expect(new ModelClientError('rl', { status: 429 }).retryable).toBe(true);
    expect(new ModelClientError('auth', { status: 401 }).retryable).toBe(false);
    expect(new ModelClientError('net').retryable).toBe(true);
  });

  it('PolicyViolationError carries the rule', () => {
    const e = new PolicyViolationError('denied', 'no-network');
    expect(e.rule).toBe('no-network');
    expect(e.details).toMatchObject({ rule: 'no-network' });
  });

  it('serializes to JSON for logs', () => {
    const j = new StoreError('io', { path: '/x' }).toJSON();
    expect(j).toMatchObject({ code: 'STORE_FAILURE', retryable: true, details: { path: '/x' } });
  });

  it('toRsiralsError normalizes unknown throws', () => {
    const e1 = toRsiralsError(new TypeError('t'));
    expect(e1).toBeInstanceOf(RsiralsError);
    const e2 = toRsiralsError('raw');
    expect(e2.message).toBe('raw');
    expect(e2.retryable).toBe(true);
  });

  it('audit chain hashes chain correctly', () => {
    const h1 = chainEventHash('GENESIS', 'event1');
    const h2 = chainEventHash(h1, 'event2');
    expect(h1).not.toBe(h2);
    expect(h1).toBe(chainEventHash('GENESIS', 'event1'));
    expect(h2).toBe(sha256(h1 + 'event2'));
  });
});
