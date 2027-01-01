import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  ConnectorRegistry,
  ReplayGuard,
  SlidingWindowCounter,
  TokenBucket,
  ValidatorCache,
  bodyByteLength,
  descriptorOf,
  normalizeScopes,
  redactHeadersForLog,
  tokenIsFresh,
  validateHost,
  verifyWebhookSignature,
  type TokenRecord,
} from './index';

describe('rate limiting', () => {
  it('allows bursts, refills fractionally and reports retry timing', () => {
    let clock = 0;
    const bucket = new TokenBucket(2, 1, () => clock);
    expect(bucket.tryTake()).toBe(true);
    expect(bucket.tryTake()).toBe(true);
    expect(bucket.tryTake()).toBe(false);
    expect(bucket.msUntilNextToken()).toBe(1_000);
    clock = 500;
    expect(bucket.peek().tokens).toBeCloseTo(0.5, 6);
    expect(bucket.msUntilNextToken()).toBe(500);
    clock = 5_000;
    expect(bucket.tryTake()).toBe(true);
    bucket.reset();
    expect(bucket.available()).toBe(2);
  });

  it('enforces an exact sliding window', () => {
    let clock = 0;
    const counter = new SlidingWindowCounter(1_000, 2, () => clock);
    expect(counter.hit()).toBe(true);
    clock = 500;
    expect(counter.hit()).toBe(true);
    expect(counter.hit()).toBe(false);
    expect(counter.resetUntil()).toBe(1_000);
    clock = 1_501;
    expect(counter.currentCount()).toBe(0);
    expect(counter.hit()).toBe(true);
  });
});

describe('cache and redaction', () => {
  it('evicts least-recently-used entries and honors TTL', () => {
    const cache = new ValidatorCache(2, 1_000);
    cache.put('a', { validator: 'v1', body: 'A', status: 200 }, 0);
    cache.put('b', { validator: 'v2', body: 'B', status: 200 }, 0);
    expect(cache.get('a', 100)?.body).toBe('A');
    cache.put('c', { validator: 'v3', body: 'C', status: 200 }, 200);
    expect(cache.size).toBe(2);
    expect(cache.get('b', 300)).toBeNull();
    expect(cache.get('c', 300)?.body).toBe('C');
    expect(cache.get('c', 1_400)).toBeNull();
  });

  it('redacts sensitive headers and counts elided ones', () => {
    const out = redactHeadersForLog([
      ['Authorization', 'secret-token'],
      ['Content-Type', 'application/json'],
      ['X-Trace', 'abc'],
    ]);
    expect(out['authorization']).toBe('[redacted]');
    expect(out['content-type']).toBe('application/json');
    expect(out['otherHeadersElided']).toBe(1);
    expect(Object.keys(out)).not.toContain('x-trace');
  });
});

describe('connector registry', () => {
  const descriptor = descriptorOf({
    id: 'relay',
    label: 'Relay',
    capabilities: ['read', 'write'],
    auth: 'token',
    configKeys: ['tokenRef'],
    secretKeys: ['token'],
    capacity: 1,
    refillPerSec: 0.1,
  });

  it('dispatches capability-checked operations', async () => {
    let clock = 0;
    const registry = new ConnectorRegistry(() => clock);
    expect(registry.register(descriptor, [
      { name: 'fetch', capability: 'read', mutating: false, handler: (params) => ({ echoed: params['key'] ?? null }) },
    ]).ok).toBe(true);
    const okResult = await registry.call('relay', 'fetch', { key: 'k1' });
    expect(okResult.ok && okResult.value).toEqual({ echoed: 'k1' });
    expect(registry.outcomesSnapshot()[0]?.ok).toBe(true);
    clock = 10_000;
    const again = await registry.call('relay', 'missing', {});
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.error.code).toBe('NOT_FOUND');
  });

  it('rejects unknown connectors, missing capabilities and throwing handlers', async () => {
    const registry = new ConnectorRegistry(() => 0);
    registry.register(descriptorOf({ id: 'svc', label: 'Svc', capabilities: ['read'], capacity: 10, refillPerSec: 1 }), [
      { name: 'edit', capability: 'write', mutating: true, handler: () => ({}) },
      { name: 'boom', capability: 'read', mutating: false, handler: () => { throw new Error('failure'); } },
    ]);
    const unknown = await registry.call('nope', 'edit', {});
    expect(unknown.ok).toBe(false);
    const denied = await registry.call('svc', 'edit', {});
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.error.code).toBe('UNAUTHORIZED');
    const thrown = await registry.call('svc', 'boom', {});
    expect(thrown.ok).toBe(false);
    if (!thrown.ok) expect(thrown.error.message).toContain('failure');
    expect(registry.outcomesSnapshot().filter((entry) => !entry.ok)).toHaveLength(3);
  });
});

describe('generic token and scope helpers', () => {
  const token = (overrides: Partial<TokenRecord> = {}): TokenRecord => ({
    connector: 'svc',
    accessRef: 'sec_1',
    refreshRef: null,
    scope: null,
    tokenType: 'bearer',
    expiresAt: 0,
    obtainedAt: 0,
    updatedAt: 0,
    ...overrides,
  });

  it('detects expired tokens with skew', () => {
    expect(tokenIsFresh(token(), 1_000_000)).toBe(true);
    expect(tokenIsFresh(token({ expiresAt: 2_000 }), 1_000)).toBe(true);
    expect(tokenIsFresh(token({ expiresAt: 2_000 }), 1_900, 200)).toBe(false);
  });

  it('normalizes scopes by trimming, deduplicating and applying aliases', () => {
    expect(normalizeScopes([' read ', 'read', '', 'write'])).toEqual(['read', 'write']);
    expect(normalizeScopes(['short'], { short: 'https://example.test/scope' })).toEqual([
      'https://example.test/scope',
    ]);
  });
});

describe('webhook verification', () => {
  const secret = 'top-secret';
  const body = '{"event":"created","n":42}';

  it('accepts a valid hex signature and rejects a tampered body', () => {
    const signature = createHmac('sha256', secret).update(body).digest('hex');
    const good = verifyWebhookSignature({ scheme: 'hex_hmac_sha256', secret, rawBody: body, headerValue: `sha256=${signature}`, now: 0 });
    expect(good.valid).toBe(true);
    expect(good.fingerprint).toHaveLength(64);
    const bad = verifyWebhookSignature({ scheme: 'hex_hmac_sha256', secret, rawBody: `${body}x`, headerValue: signature, now: 0 });
    expect(bad.valid).toBe(false);
    expect(bad.reason).toContain('mismatch');
    const missing = verifyWebhookSignature({ scheme: 'hex_hmac_sha256', secret, rawBody: body, headerValue: null, now: 0 });
    expect(missing.reason).toBe('missing signature header');
  });

  it('verifies timestamped signatures and rejects stale timestamps', () => {
    const ts = 1_000;
    const digest = createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex');
    const header = `t=${ts},v1=${digest}`;
    const good = verifyWebhookSignature({
      scheme: 'v1_timestamped',
      secret,
      rawBody: body,
      headerValue: header,
      timestampHeader: header,
      now: ts * 1_000 + 1_000,
    });
    expect(good.valid).toBe(true);
    const stale = verifyWebhookSignature({
      scheme: 'v1_timestamped',
      secret,
      rawBody: body,
      headerValue: header,
      timestampHeader: header,
      now: ts * 1_000 + 10 * 60_000,
    });
    expect(stale.valid).toBe(false);
    expect(stale.reason).toContain('replay window');
  });

  it('guards replays and prunes old fingerprints', () => {
    const guard = new ReplayGuard();
    expect(guard.accept('fp', 0, 1_000)).toBe(true);
    expect(guard.accept('fp', 500, 1_000)).toBe(false);
    expect(guard.accept('fp', 1_100, 1_000)).toBe(true);
    expect(guard.size).toBe(1);
  });

  it('validates relay hosts and computes byte-accurate body length', () => {
    expect(validateHost('mail.example.com')).toBeNull();
    expect(validateHost('169.254.169.254')).toContain('link-local');
    expect(validateHost('user@host.example')).toContain('forbidden');
    expect(validateHost('localhost')).toContain('single-label');
    expect(bodyByteLength('aé')).toBe(3);
  });
});
