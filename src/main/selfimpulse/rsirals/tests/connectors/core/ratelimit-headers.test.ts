/** Rate-limit header parsing across platform conventions (Discord/GitHub/
 * Slack/Telegram/HTTP) + the local RateLimitModel admission machinery. */
import { describe, expect, it } from 'vitest';
import {
  detectRateLimitStyle,
  headerValue,
  isExhausted,
  parseEpochSeconds,
  parseIntHeader,
  parseRateLimitHeaders,
  parseRetryAfter,
  waitTimeMs,
} from '../../../src/connectors/core/ratelimits/headers.js';
import {
  PLATFORM_RATE_LIMIT_PRESETS,
  RateLimitModel,
  presetFor,
} from '../../../src/connectors/core/ratelimits/model.js';
import { ConnectorRateLimitError } from '../../../src/connectors/core/errors/index.js';

const NOW = 1_700_000_000_000;

describe('headerValue + primitive parsers', () => {
  it('headerValue is case-insensitive', () => {
    expect(headerValue({ 'X-RateLimit-Limit': '5' }, 'x-ratelimit-limit')).toBe('5');
    expect(headerValue({ 'retry-after': '2' }, 'Retry-After')).toBe('2');
    expect(headerValue({}, 'nope')).toBeNull();
  });

  it('parseRetryAfter handles delta-seconds, HTTP-dates and garbage', () => {
    expect(parseRetryAfter('30', NOW)).toBe(30_000);
    expect(parseRetryAfter('  7 ', NOW)).toBe(7_000);
    const future = new Date(NOW + 90_000).toUTCString();
    expect(parseRetryAfter(future, NOW)).toBe(90_000);
    expect(parseRetryAfter(new Date(NOW - 5_000).toUTCString(), NOW)).toBe(0); // clamped
    expect(parseRetryAfter('not-a-date', NOW)).toBeNull();
    expect(parseRetryAfter(null)).toBeNull();
    expect(parseRetryAfter('')).toBeNull();
  });

  it('parseEpochSeconds keeps sub-second precision as ms', () => {
    expect(parseEpochSeconds('1700000000.25')).toBe(1_700_000_000_250);
    expect(parseEpochSeconds('abc')).toBeNull();
    expect(parseEpochSeconds(null)).toBeNull();
  });

  it('parseIntHeader floors floats and rejects junk', () => {
    expect(parseIntHeader('42')).toBe(42);
    expect(parseIntHeader('41.9')).toBe(41);
    expect(parseIntHeader('x')).toBeNull();
    expect(parseIntHeader('')).toBeNull();
    expect(parseIntHeader(null)).toBeNull();
  });
});

describe('parseRateLimitHeaders per style', () => {
  it('discord: counters + epoch reset + reset-after + bucket + global flags', () => {
    const headers = {
      'x-ratelimit-limit': '5',
      'x-ratelimit-remaining': '1',
      'x-ratelimit-reset': '1700000001.5',
      'x-ratelimit-reset-after': '1.5',
      'x-ratelimit-bucket': 'abc123',
      'x-ratelimit-global': 'true',
      'retry-after': '2',
    };
    const snap = parseRateLimitHeaders(headers, 'discord', NOW);
    expect(snap).toMatchObject({
      limit: 5,
      remaining: 1,
      resetAtMs: 1_700_000_001_500,
      resetAfterMs: 1_500,
      bucket: 'abc123',
      global: true,
      style: 'discord',
      retryAfterMs: 2_000,
    });
    expect(isExhausted(snap, NOW)).toBe(true);
    expect(waitTimeMs(snap, NOW)).toBe(2_000); // Retry-After dominates the candidates
  });

  it('discord: scope=global also flags global', () => {
    const snap = parseRateLimitHeaders({ 'x-ratelimit-scope': 'global' }, 'discord', NOW);
    expect(snap.global).toBe(true);
  });

  it('github: reset-absolute converted into a relative wait', () => {
    const snap = parseRateLimitHeaders(
      { 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': '4999', 'x-ratelimit-reset': '1700000060' },
      'github',
      NOW,
    );
    expect(snap).toMatchObject({ limit: 5000, remaining: 4999, resetAtMs: 1_700_000_060_000, resetAfterMs: 60_000, global: false });
    expect(isExhausted(snap, NOW)).toBe(false);
  });

  it('slack: tier bucket + app-rate-limited + Retry-After derived reset', () => {
    const limited = parseRateLimitHeaders(
      { 'retry-after': '12', 'x-app-rate-limited': '1' },
      'slack',
      NOW,
    );
    expect(limited).toMatchObject({ bucket: null, global: true, retryAfterMs: 12_000, resetAfterMs: 12_000, resetAtMs: NOW + 12_000 });
    const ok = parseRateLimitHeaders({ 'x-accepted-usage-tier': '3' }, 'slack', NOW);
    expect(ok.bucket).toBe('tier:3');
    expect(ok.global).toBe(false);
  });

  it('telegram: body-borne retry-after surfaced as a header', () => {
    const snap = parseRateLimitHeaders({ 'x-telegram-retry-after': '3' }, 'telegram', NOW);
    expect(snap).toMatchObject({ retryAfterMs: 3_000, resetAfterMs: 3_000, resetAtMs: NOW + 3_000, style: 'telegram' });
    // falls back to plain Retry-After when the platform header is absent
    expect(parseRateLimitHeaders({ 'retry-after': '9' }, 'telegram', NOW).retryAfterMs).toBe(9_000);
  });

  it('http-standard: Retry-After only', () => {
    const snap = parseRateLimitHeaders({ 'retry-after': '5' }, 'http-standard', NOW);
    expect(snap).toMatchObject({ limit: null, remaining: null, bucket: null, global: false, retryAfterMs: 5_000 });
    expect(isExhausted(snap, NOW)).toBe(true);
    expect(parseRateLimitHeaders({}, 'http-standard', NOW).retryAfterMs).toBeNull();
  });
});

describe('detectRateLimitStyle', () => {
  it('recognizes each convention from raw headers', () => {
    expect(detectRateLimitStyle({ 'x-ratelimit-bucket': 'b' })).toBe('discord');
    expect(detectRateLimitStyle({ 'x-ratelimit-reset-after': '1' })).toBe('discord');
    expect(detectRateLimitStyle({ 'x-ratelimit-limit': '1', 'x-ratelimit-reset': '2' })).toBe('github');
    expect(detectRateLimitStyle({ 'x-accepted-usage-tier': '2' })).toBe('slack');
    expect(detectRateLimitStyle({ 'x-app-rate-limited': '1' })).toBe('slack');
    expect(detectRateLimitStyle({ 'x-telegram-retry-after': '1' })).toBe('telegram');
    expect(detectRateLimitStyle({ 'retry-after': '4' })).toBe('http-standard');
    expect(detectRateLimitStyle({})).toBe('http-standard');
  });
});

describe('RateLimitModel', () => {
  it('exposes per-platform presets with a generic fallback', () => {
    expect(PLATFORM_RATE_LIMIT_PRESETS['discord']!.style).toBe('discord');
    expect(PLATFORM_RATE_LIMIT_PRESETS['slack']!.defaultLimit).toBe(1);
    expect(presetFor('icq')).toEqual({ platform: 'icq', style: 'http-standard', defaultLimit: null, windowMs: 1_000 });
  });

  it('folds discord headers into a bucket and admits while tokens remain', () => {
    const model = new RateLimitModel('discord', () => NOW);
    const snap = model.update({ 'x-ratelimit-limit': '5', 'x-ratelimit-remaining': '3', 'x-ratelimit-reset': '1700000010', 'x-ratelimit-bucket': 'b1' });
    expect(snap.bucket).toBe('b1');
    expect(model.check('b1')).toEqual({ allowed: true, waitMs: 0, bucket: 'b1' });
    // local accounting decrements between header refreshes
    model.registerHit('b1');
    model.registerHit('b1');
    expect(model.check('b1')).toEqual({ allowed: true, waitMs: 0, bucket: 'b1' });
    model.registerHit('b1'); // now 0
    const blocked = model.check('b1');
    expect(blocked.allowed).toBe(false);
    expect(blocked.waitMs).toBe(10_000);
    expect(model.isBlocked()).toBe(true);
    expect(model.blockedForMs()).toBe(10_000);
  });

  it('unblocks after the window rolls over even without fresh headers', () => {
    let t = NOW;
    const model = new RateLimitModel('discord', () => t);
    model.update({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String((t + 1_000) / 1000) });
    expect(model.check().allowed).toBe(false);
    t += 2_000;
    expect(model.check().allowed).toBe(true);
  });

  it('unknown buckets are allowed (no header data yet)', () => {
    const model = new RateLimitModel('slack', () => NOW);
    expect(model.check('never-seen')).toEqual({ allowed: true, waitMs: 0, bucket: 'never-seen' });
    expect(model.blockedForMs()).toBe(0);
  });

  it('registerRateLimitHit produces a typed error with the server hint', () => {
    const model = new RateLimitModel('slack', () => NOW);
    const err = model.registerRateLimitHit({ 'retry-after': '8' });
    expect(err).toBeInstanceOf(ConnectorRateLimitError);
    expect(err.retryAfterMs).toBe(8_000);
    expect(err.retryable).toBe(true);
    // slack carries no remaining-counter, so the local block is 0 (the error
    // still carries the wait hint); discord-style counters DO block locally
    expect(model.blockedForMs()).toBe(0);
    const discordModel = new RateLimitModel('discord', () => NOW);
    discordModel.registerRateLimitHit({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1700000008' });
    expect(discordModel.blockedForMs()).toBe(8_000);
  });

  it('tracks multiple buckets independently and supports clearing', () => {
    const model = new RateLimitModel('discord', () => NOW);
    model.update({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1700000010', 'x-ratelimit-bucket': 'a' });
    model.update({ 'x-ratelimit-remaining': '5', 'x-ratelimit-reset': '1700000010', 'x-ratelimit-bucket': 'b' });
    expect(model.check('a').allowed).toBe(false);
    expect(model.check('b').allowed).toBe(true);
    expect(model.bucketStates()).toHaveLength(2);
    expect(model.clear('a')).toBe(true);
    expect(model.clear('a')).toBe(false);
    expect(model.check('a').allowed).toBe(true);
  });
});
