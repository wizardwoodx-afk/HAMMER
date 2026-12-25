/** Connection support machinery: exponential backoff with jitter + Retry-After,
 * clock-skew compensation (EWMA), heartbeat keepalives and resume cursors. */
import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_BACKOFF_POLICIES,
  BackoffController,
  backoffDelayMs,
  rawDelayMs,
  type BackoffPolicy,
} from '../../../src/connectors/core/connection/backoff.js';
import { SkewCompensator, parseHttpDate } from '../../../src/connectors/core/connection/clock-skew.js';
import { HeartbeatKeeper } from '../../../src/connectors/core/connection/heartbeat.js';
import type { TransportClock } from '../../../src/connectors/core/connection/transports.js';
import {
  JsonlCursorStore,
  MemoryCursorStore,
  ResumeTracker,
  assertCursorShape,
} from '../../../src/connectors/core/connection/cursor.js';
import { ConnectorError } from '../../../src/connectors/core/errors/index.js';
import { Rng } from '../../../src/core/utils/rng.js';

describe('backoff policy', () => {
  const policy: BackoffPolicy = { baseMs: 500, maxMs: 8_000, jitter: 'none', factor: 2 };

  it('rawDelayMs grows exponentially with the attempt number', () => {
    expect(rawDelayMs(policy, 1)).toBe(500);
    expect(rawDelayMs(policy, 2)).toBe(1_000);
    expect(rawDelayMs(policy, 4)).toBe(4_000);
    expect(rawDelayMs({ ...policy, factor: 3 }, 3)).toBe(4_500);
  });

  it('full jitter stays within [0, capped]', () => {
    const p: BackoffPolicy = { baseMs: 1_000, maxMs: 4_000, jitter: 'full' };
    for (let i = 0; i < 200; i++) {
      const d = backoffDelayMs(p, 1, () => i / 200);
      expect(d).toBeLessThanOrEqual(1_000);
      expect(d).toBeGreaterThanOrEqual(0);
      // beyond the cap the ceiling clamps
      expect(backoffDelayMs(p, 10, () => i / 200)).toBeLessThanOrEqual(4_000);
    }
  });

  it('equal jitter stays within [capped/2, capped]', () => {
    const p: BackoffPolicy = { baseMs: 1_000, maxMs: 2_000, jitter: 'equal' };
    for (let i = 0; i <= 100; i++) {
      const d = backoffDelayMs(p, 1, () => i / 100);
      expect(d).toBeGreaterThanOrEqual(500);
      expect(d).toBeLessThanOrEqual(1_000);
    }
  });

  it('no jitter returns the raw capped delay', () => {
    expect(backoffDelayMs(policy, 3, () => 0.99)).toBe(2_000);
  });

  it('Retry-After overrides the computed delay when larger', () => {
    expect(backoffDelayMs(policy, 1, () => 0, { retryAfterMs: 60_000 })).toBe(60_000);
    expect(backoffDelayMs(policy, 1, () => 1, { retryAfterMs: 10 })).toBe(500); // computed wins
  });

  it('BackoffController counts attempts, resets on success, exposes its policy', () => {
    const controller = new BackoffController(policy, new Rng(1));
    expect(controller.attempts()).toBe(0);
    expect(controller.next()).toBe(500);
    expect(controller.next()).toBe(1_000);
    expect(controller.attempts()).toBe(2);
    controller.reset();
    expect(controller.attempts()).toBe(0);
    expect(controller.next()).toBe(500);
    expect(controller.policySnapshot()).toEqual({ baseMs: 500, maxMs: 8_000, jitter: 'none', factor: 2 });
  });

  it('ships reference policies per transport kind', () => {
    expect(DEFAULT_BACKOFF_POLICIES.websocket).toMatchObject({ baseMs: 500, maxMs: 60_000, jitter: 'full' });
    expect(DEFAULT_BACKOFF_POLICIES['long-poll']!.jitter).toBe('equal');
    expect(DEFAULT_BACKOFF_POLICIES.webhook!.maxMs).toBe(300_000);
    expect(DEFAULT_BACKOFF_POLICIES.api!.baseMs).toBe(250);
  });
});

describe('clock-skew compensation', () => {
  it('parses HTTP Date headers and rejects garbage', () => {
    const local = 1_700_000_000_000;
    const header = new Date(local + 3_000).toUTCString();
    expect(parseHttpDate(header, local)).toEqual({ localTime: local, serverTime: local + 3_000 });
    expect(parseHttpDate('nope', local)).toBeNull();
    expect(parseHttpDate(null, local)).toBeNull();
  });

  it('first observation becomes the estimate; later samples EWMA-smooth', () => {
    let local = 1_000_000;
    const skew = new SkewCompensator({ alpha: 0.5, localNow: () => local });
    expect(skew.observe(local + 1_000)).toBe(1_000); // server 1s ahead
    local += 100;
    // second sample: server 2s ahead of local → offset = 2_000 →
    // ewma = 0.5*2000 + 0.5*1000 = 1500
    expect(skew.observe(local + 2_000)).toBe(1_500);
    expect(skew.samples()).toBe(2);
    expect(skew.now()).toBe(local + 1_500);
    expect(skew.toPlatformTime(local)).toBe(local + 1_500);
    expect(skew.toLocalTime(local + 1_500)).toBe(local);
    expect(skew.isSynced(1_000)).toBe(false); // 1.5s offset exceeds a 1s tolerance
    expect(skew.isSynced(2_000)).toBe(true);
  });

  it('rejects implausible offsets (hijack / broken headers) and keeps the estimate', () => {
    const skew = new SkewCompensator({ alpha: 0.5, localNow: () => 1_000 });
    expect(skew.observe(2_000)).toBe(1_000);
    expect(skew.observe(1_000 + 10 * 24 * 60 * 60 * 1000)).toBe(1_000); // 10 days: rejected
    expect(skew.samples()).toBe(1);
    skew.observeDateHeader(new Date(1_000 + 1_200).toUTCString());
    expect(skew.samples()).toBe(2);
    expect(skew.observeDateHeader('garbage')).toBeNull();
  });

  it('reset clears the estimate; alpha is validated', () => {
    const skew = new SkewCompensator({ localNow: () => 0 });
    skew.observe(5_000);
    expect(skew.offsetMs()).toBe(5_000);
    skew.reset();
    expect(skew.offsetMs()).toBe(0);
    expect(() => new SkewCompensator({ alpha: 0 })).toThrow();
  });
});

describe('heartbeat keeper', () => {
  function fakeClock(start = 0): TransportClock & { t: number } {
    return {
      t: start,
      now() {
        return this.t;
      },
      async sleep(ms: number) {
        this.t += ms;
        // yield to the event loop so the heartbeat loop cannot starve the
        // macrotask queue with an unbounded microtask chain (real transports
        // sleep on timers and naturally yield)
        await new Promise<void>((resolve) => setImmediate(resolve));
      },
    } as TransportClock & { t: number };
  }

  it('pings on the interval (±jitter) with a seeded RNG', async () => {
    const clock = fakeClock();
    let pings = 0;
    const keeper = new HeartbeatKeeper({
      platform: 'slack',
      clock,
      ping: () => {
        pings++;
        return true;
      },
      intervalMs: 1_000,
      jitterFraction: 0.1,
      rng: new Rng(3),
    });
    const running = keeper.start();
    // yield a deterministic number of event-loop turns: each turn lets the
    // fake-clock loop complete exactly one ping cycle
    for (let i = 0; i < 150; i++) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    keeper.stop();
    await running;
    expect(pings).toBeGreaterThanOrEqual(100); // ~1 ping per yielded turn
    for (let i = 0; i < 50; i++) {
      const d = keeper.nextDelayMs();
      expect(d).toBeGreaterThanOrEqual(900);
      expect(d).toBeLessThanOrEqual(1_100);
    }
    expect(keeper.stats().sentPings).toBe(pings);
  });

  it('flips stale on missing pongs and un-stales on activity', async () => {
    const clock = fakeClock();
    const flips: boolean[] = [];
    let pingOk = true;
    const keeper = new HeartbeatKeeper({
      platform: 'slack',
      clock,
      ping: () => pingOk,
      intervalMs: 100,
      staleAfterMs: 150,
      onStaleChange: (stale) => flips.push(stale),
    });
    const running = keeper.start();
    for (let i = 0; i < 100 && keeper.stats().sentPings === 0; i++) {
      await new Promise<void>((r) => setImmediate(r));
    }
    keeper.recordPong(clock.t);
    pingOk = false; // sends start failing → stale flips exactly once
    for (let i = 0; i < 100 && !flips.includes(true); i++) {
      await new Promise<void>((r) => setImmediate(r));
    }
    keeper.stop();
    await running;
    expect(flips[0]).toBe(true);
    expect(keeper.isStale()).toBe(true);
    expect(keeper.stats().missedPongs).toBeGreaterThan(0);
    // activity clears staleness
    keeper.recordPong(clock.t);
    expect(keeper.isStale()).toBe(false);
  });

  it('no pong ever + elapsed window → stale', async () => {
    const clock = fakeClock();
    const keeper = new HeartbeatKeeper({
      platform: 'slack',
      clock,
      ping: () => true,
      intervalMs: 50,
      staleAfterMs: 120,
    });
    const running = keeper.start();
    for (let i = 0; i < 100 && !keeper.stats().stale; i++) {
      await new Promise<void>((r) => setImmediate(r));
    }
    keeper.stop();
    await running;
    expect(keeper.stats().stale).toBe(true);
  });
});

describe('resume cursors', () => {
  it('memory store: put/get/list/clear by platform+stream', async () => {
    const store = new MemoryCursorStore();
    await store.put({ platform: 'slack', stream: 'default', cursor: 'c1', updatedAt: 1, eventsConsumed: 1 });
    await store.put({ platform: 'slack', stream: 'C1', cursor: 'c2', updatedAt: 2, eventsConsumed: 5 });
    await store.put({ platform: 'discord', stream: 'default', cursor: 'd1', updatedAt: 3, eventsConsumed: 2 });
    expect((await store.get('slack', 'default'))!.cursor).toBe('c1');
    expect((await store.get('slack', 'C1'))!.cursor).toBe('c2');
    expect(await store.get('slack', 'nope')).toBeNull();
    expect((await store.list('slack')).map((c) => c.stream).sort()).toEqual(['C1', 'default']);
    expect(await store.clear('slack', 'C1')).toBe(true);
    expect(await store.clear('slack', 'C1')).toBe(false);
    expect(await store.get('slack', 'C1')).toBeNull();
  });

  it('jsonl store: persists, reloads, and skips torn tail lines', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rsirals-cursors-'));
    const path = join(dir, 'cursors.jsonl');
    try {
      const store = new JsonlCursorStore(path);
      await store.put({ platform: 'slack', stream: 'default', cursor: 'c-1', updatedAt: 10, eventsConsumed: 1 });
      await store.put({ platform: 'slack', stream: 'default', cursor: 'c-2', updatedAt: 11, eventsConsumed: 2 });
      await store.put({ platform: 'telegram', stream: 'default', cursor: 't-1', updatedAt: 12, eventsConsumed: 3 });
      // new instance over the same file reloads state
      const reloaded = new JsonlCursorStore(path);
      expect((await reloaded.get('slack', 'default'))!.cursor).toBe('c-2');
      expect((await reloaded.get('telegram', 'default'))!.eventsConsumed).toBe(3);

      // torn tail write: corrupt the tail, replay stops at the first broken
      // line (the file holds one line per upserted stream: c-2 + t-1)
      const raw = await readFile(path, 'utf8');
      const lines = raw.split('\n').filter(Boolean);
      expect(lines).toHaveLength(2);
      await writeFile(path, `${lines.slice(0, 1).join('\n')}\n{broken json\n`, 'utf8');
      const salvaged = new JsonlCursorStore(path);
      expect((await salvaged.list('slack')).map((c) => c.cursor)).toEqual(['c-2']);
      expect(await salvaged.get('telegram', 'default')).toBeNull();

      // clear persists the removal
      await salvaged.clear('slack', 'default');
      expect(await new JsonlCursorStore(path).get('slack', 'default')).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('ResumeTracker advances monotonically and counts consumed events', async () => {
    const store = new MemoryCursorStore();
    const tracker = new ResumeTracker('slack', store);
    expect(await tracker.current()).toBeNull();
    expect(await tracker.advance('100', 1_000)).toBe(true);
    expect(await tracker.advance('101', 1_001)).toBe(true);
    expect(await tracker.advance('100', 1_002)).toBe(false); // backwards refused
    expect(await tracker.advance('101', 1_003)).toBe(false); // duplicate no-op
    expect(await tracker.advance('90', 1_004, true)).toBe(true); // forced reset
    const stored = await store.get('slack', 'default');
    expect(stored).toMatchObject({ cursor: '90', eventsConsumed: 3 });
    await tracker.reset();
    expect(await tracker.current()).toBeNull();
  });

  it('opaque cursors overwrite freely (unknown ordering)', async () => {
    const store = new MemoryCursorStore();
    const tracker = new ResumeTracker('slack', store, 'events');
    await tracker.advance('opaque-abc', 1);
    expect(await tracker.advance('opaque-xyz', 2)).toBe(true);
    expect(await tracker.current()).toBe('opaque-xyz');
  });

  it('assertCursorShape rejects empty and oversized cursors', () => {
    expect(() => assertCursorShape('')).toThrow(ConnectorError);
    expect(() => assertCursorShape('x'.repeat(513))).toThrow(ConnectorError);
    expect(() => assertCursorShape('fine')).not.toThrow();
  });
});
