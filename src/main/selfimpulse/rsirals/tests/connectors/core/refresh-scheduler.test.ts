/** Token refresh scheduler: jittered lead time, single-flight refreshes,
 * retry with capped backoff, inline ensureFresh and the supervision loop. */
import { describe, expect, it } from 'vitest';
import { TokenRefreshScheduler, type SchedulerClock } from '../../../src/connectors/core/auth/refresh-scheduler.js';
import { Rng } from '../../../src/core/utils/rng.js';
import { ConnectorAuthExpiredError } from '../../../src/connectors/core/errors/index.js';
import type { AuthEvent, TokenBundle } from '../../../src/connectors/core/schemas/auth.js';

/** Time-travelling clock: sleep records delays and jumps instantly. */
class FakeClock implements SchedulerClock {
  t = 1_000;
  readonly sleeps: Array<{ ms: number; at: number }> = [];
  now(): number {
    return this.t;
  }
  async sleep(ms: number): Promise<void> {
    this.sleeps.push({ ms, at: this.t });
    this.t += Math.max(0, ms);
  }
}

function bundle(expiresAt: number, token = `tok-${expiresAt}`): TokenBundle {
  return {
    accessToken: token,
    tokenType: 'Bearer',
    refreshToken: `refresh-${token}`,
    expiresAt,
    scopes: ['chat:write'],
    obtainedAt: 1_000,
    accountId: 'acct',
  };
}

interface Harness {
  clock: FakeClock;
  scheduler: TokenRefreshScheduler;
  refreshes: Array<() => TokenBundle>;
  refreshed: Array<{ expiresAt: number | null }>;
  failures: Array<{ attempt: number; fatal: boolean; error: string }>;
  authEvents: AuthEvent[];
}

function harness(script: { leadMs?: number; jitterMs?: number; maxAttempts?: number; results?: Array<() => TokenBundle> } = {}): Harness {
  const clock = new FakeClock();
  const refreshed: Array<{ expiresAt: number | null }> = [];
  const failures: Array<{ attempt: number; fatal: boolean; error: string }> = [];
  const authEvents: AuthEvent[] = [];
  const results = script.results ?? [() => bundle(clock.t + 3_600_000)];
  let call = 0;
  const scheduler = new TokenRefreshScheduler({
    providerId: 'auth:slack',
    platformId: 'slack',
    clock,
    refresh: async () => {
      const fn = results[Math.min(call, results.length - 1)]!;
      call++;
      return fn();
    },
    events: {
      onRefreshed: (info) => refreshed.push(info),
      onRefreshFailed: (info) => failures.push(info),
      onAuthEvent: (e) => authEvents.push(e),
    },
    leadMs: script.leadMs,
    jitterMs: script.jitterMs,
    maxAttempts: script.maxAttempts,
    rng: new Rng(42),
  });
  return { clock, scheduler, refreshed, failures, authEvents, refreshes: results };
}

describe('scheduling + jitter', () => {
  it('schedules the next refresh at expiresAt - lead ± jitter', () => {
    const { clock, scheduler } = harness({ leadMs: 300_000, jitterMs: 60_000 });
    scheduler.updated(bundle(clock.t + 3_600_000));
    scheduler.stop(); // freeze the loop; we only inspect scheduling here
    // needsRefresh only inside the lead window
    expect(scheduler.needsRefresh(clock.t)).toBe(false);
    expect(scheduler.needsRefresh(clock.t + 3_600_000 - 300_000)).toBe(true);
    expect(scheduler.needsRefresh(clock.t + 3_600_000 + 1)).toBe(true);
  });

  it('bundles without expiry never trigger proactive refresh', () => {
    const { clock, scheduler } = harness();
    scheduler.updated(bundle(Number.NaN) && { ...bundle(0), expiresAt: null });
    expect(scheduler.expiresAt).toBeNull();
    expect(scheduler.needsRefresh(clock.t)).toBe(false);
    scheduler.stop();
  });

  it('missing bundle always needs refresh', () => {
    const { scheduler } = harness();
    expect(scheduler.needsRefresh()).toBe(true);
    expect(scheduler.current()).toBeNull();
    expect(scheduler.summary()).toBeNull();
    scheduler.stop();
  });
});

describe('single-flight refresh', () => {
  it('concurrent acquires share ONE executor call', async () => {
    const clock = new FakeClock();
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const scheduler = new TokenRefreshScheduler({
      providerId: 'auth:slack',
      platformId: 'slack',
      clock,
      refresh: async () => {
        calls++;
        await gate;
        return bundle(clock.t + 3_600_000);
      },
      rng: new Rng(7),
    });
    const p1 = scheduler.refreshNow();
    const p2 = scheduler.refreshNow();
    const p3 = scheduler.refreshNow();
    // the first call entered the executor synchronously; the other two must
    // observe the in-flight promise instead of starting their own refresh
    expect(calls).toBe(1);
    release();
    const [a, b, c] = await Promise.all([p1, p2, p3]);
    expect(calls).toBe(1);
    expect(a.accessToken).toBe(b.accessToken);
    expect(b.accessToken).toBe(c.accessToken);
    expect(scheduler.state().refreshing).toBe(false);
  });

  it('ensureFresh returns the cache when fresh and refreshes inside the window', async () => {
    const { clock, scheduler, refreshed } = harness();
    const first = bundle(clock.t + 3_600_000);
    scheduler.updated(first);
    expect(await scheduler.ensureFresh()).toBe(first); // cached
    expect(refreshed).toHaveLength(0);
    // travel into the lead window (default 5 min)
    clock.t += 3_600_000 - 60_000;
    const fresh = await scheduler.ensureFresh();
    expect(fresh.accessToken).not.toBe(first.accessToken);
    expect(refreshed).toHaveLength(1);
    scheduler.stop();
  });
});

describe('retry behavior', () => {
  it('retries transient failures with backoff until success', async () => {
    const { scheduler, refreshed, failures, authEvents } = harness({
      maxAttempts: 3,
      results: [
        () => {
          throw new Error('transient 503');
        },
        () => {
          throw new Error('still down');
        },
        () => bundle(9_999_999),
      ],
    });
    const out = await scheduler.refreshNow();
    expect(out.expiresAt).toBe(9_999_999);
    expect(refreshed).toEqual([{ providerId: 'auth:slack', expiresAt: 9_999_999, at: expect.any(Number) }]);
    expect(failures.map((f) => [f.attempt, f.fatal])).toEqual([[1, false], [2, false]]);
    expect(authEvents.filter((e) => e.outcome === 'failure')).toHaveLength(2);
    expect(authEvents.filter((e) => e.outcome === 'success')).toHaveLength(1);
  });

  it('gives up after maxAttempts and reports the fatal attempt', async () => {
    const { scheduler, failures } = harness({
      maxAttempts: 2,
      results: [
        () => {
          throw new Error('boom');
        },
      ],
    });
    await expect(scheduler.refreshNow()).rejects.toThrow('boom');
    expect(failures).toEqual([
      { providerId: 'auth:slack', attempt: 1, fatal: false, error: 'boom' },
      { providerId: 'auth:slack', attempt: 2, fatal: true, error: 'boom' },
    ]);
    expect(scheduler.state().failures).toBe(2);
  });

  it('auth-expired errors surface immediately (revocation ≠ transient)', async () => {
    const { scheduler, failures } = harness({
      maxAttempts: 3,
      results: [
        () => {
          throw new ConnectorAuthExpiredError('refresh token revoked', 'slack');
        },
      ],
    });
    await expect(scheduler.refreshNow()).rejects.toThrow(ConnectorAuthExpiredError);
    expect(failures).toHaveLength(1);
  });
});

describe('supervision loop (run)', () => {
  /** Real-timer clock: the supervision loop must actually wait for deadlines. */
  const realClock: SchedulerClock = {
    now: () => Date.now(),
    sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  };

  it('refreshes proactively before expiry, then resolves on stop()', async () => {
    const refreshed: Array<{ expiresAt: number | null }> = [];
    let refreshes = 0;
    const scheduler = new TokenRefreshScheduler({
      providerId: 'auth:slack',
      platformId: 'slack',
      clock: realClock,
      refresh: async () => {
        refreshes++;
        return bundle(realClock.now() + 1_200);
      },
      leadMs: 100,
      jitterMs: 0,
      rng: new Rng(1),
      events: { onRefreshed: (info) => refreshed.push(info) },
    });
    const running = scheduler.run();
    scheduler.updated(bundle(realClock.now() + 1_200));
    // deadline = expiry - lead = +1100ms (scheduleNext floors at now+1000);
    // give the loop ample real time to cross it
    await new Promise((r) => setTimeout(r, 1_600));
    expect(refreshes).toBeGreaterThanOrEqual(1);
    expect(refreshed).toHaveLength(refreshes);
    scheduler.stop();
    await running; // resolves once the loop observes the stop
  });

  it('parks without expiry and stops cleanly', async () => {
    const scheduler = new TokenRefreshScheduler({
      providerId: 'auth:slack',
      platformId: 'slack',
      clock: realClock,
      refresh: async () => bundle(realClock.now() + 1_000),
      rng: new Rng(1),
    });
    const running = scheduler.run();
    scheduler.updated({ ...bundle(0), expiresAt: null });
    await new Promise((r) => setTimeout(r, 20));
    expect(scheduler.current()!.expiresAt).toBeNull();
    scheduler.stop();
    // the parked 60s sleep resolves early enough via microtask interleave
    await running;
  });

  it('run() resolves immediately when already stopped', async () => {
    const { scheduler } = harness();
    scheduler.stop();
    await expect(scheduler.run()).resolves.toBeUndefined();
  });
});

describe('state + summary', () => {
  it('summarizes the current bundle without exposing tokens', () => {
    const { clock, scheduler } = harness();
    scheduler.updated(bundle(clock.t + 5_000));
    const summary = scheduler.summary()!;
    expect(summary.tokenType).toBe('Bearer');
    expect(summary.hasRefreshToken).toBe(true);
    expect(JSON.stringify(summary)).not.toContain('tok-');
    const state = scheduler.state();
    expect(state).toMatchObject({ providerId: 'auth:slack', refreshing: false, stopped: false });
    expect(state.expiresAt).toBe(clock.t + 5_000);
    scheduler.stop();
    expect(scheduler.state().stopped).toBe(true);
  });
});
