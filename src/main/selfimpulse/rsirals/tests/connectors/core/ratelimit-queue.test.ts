/** RateLimitQueue: priority ordering (user > interactive > background),
 * burst smoothing via the local token bucket, 429 handling with retry-in-place
 * and server Retry-After, plus admission against the bucket model. */
import { describe, expect, it } from 'vitest';
import { PRIORITY, RateLimitQueue } from '../../../src/connectors/core/ratelimits/limiter.js';
import { ConnectorRateLimitError } from '../../../src/connectors/core/errors/index.js';
import { CancelledError } from '../../../src/core/errors/index.js';

/** Deterministic clock: sleep() records the requested delay and jumps time. */
class FakeClock {
  t = 1_000;
  readonly sleeps: number[] = [];
  now(): number {
    return this.t;
  }
  async sleep(ms: number): Promise<void> {
    this.sleeps.push(ms);
    this.t += Math.max(0, ms);
  }
}

function makeQueue(clock: FakeClock, opts: { callsPerSecond?: number; burst?: number } = {}) {
  const events: Array<{ bucket: string | null; retryAfterMs: number | null; global: boolean }> = [];
  const queue = new RateLimitQueue({
    platform: 'discord',
    clock,
    callsPerSecond: opts.callsPerSecond,
    burst: opts.burst,
    onRateLimit: (e) => events.push({ bucket: e.bucket, retryAfterMs: e.retryAfterMs, global: e.global }),
  });
  return { queue, events, clock };
}

describe('priority ordering', () => {
  it('runs user messages ahead of interactive reads ahead of background sync', async () => {
    const { queue } = makeQueue(new FakeClock(), { callsPerSecond: 100, burst: 100 });
    const order: string[] = [];
    // background enters first; while it executes, the higher priorities enqueue
    await Promise.all([
      queue.submit(async () => 'bg', { priority: PRIORITY.background }).then((r) => order.push(`done:${r}`)),
      queue.submit(async () => 'user', { priority: PRIORITY.userMessage }).then((r) => order.push(`done:${r}`)),
      queue.submit(async () => 'interactive', { priority: PRIORITY.interactive }).then((r) => order.push(`done:${r}`)),
    ]);
    // background started first (it was the only entry when drain began),
    // but the user message must overtake the interactive read
    expect(order).toEqual(['done:bg', 'done:user', 'done:interactive']);
    expect(queue.stats()).toMatchObject({ queued: 0, inflight: 0, completed: 3, failed: 0 });
  });

  it('insertByPriority keeps the queue tier-sorted and stable within a tier', async () => {
    const { queue } = makeQueue(new FakeClock(), { callsPerSecond: 100, burst: 100 });
    const seen: number[] = [];
    const submissions = [
      queue.submit(async () => 1, { priority: PRIORITY.background }).then((r) => seen.push(r)),
      queue.submit(async () => 2, { priority: PRIORITY.background }).then((r) => seen.push(r)),
      queue.submit(async () => 3, { priority: PRIORITY.interactive }).then((r) => seen.push(r)),
      queue.submit(async () => 4, { priority: PRIORITY.userMessage }).then((r) => seen.push(r)),
      queue.submit(async () => 5, { priority: PRIORITY.interactive }).then((r) => seen.push(r)),
    ];
    await Promise.all(submissions);
    expect(seen).toEqual([1, 4, 3, 5, 2]);
  });
});

describe('burst smoothing (local token bucket)', () => {
  it('allows the burst, then paces to the sustained rate', async () => {
    const clock = new FakeClock();
    const { queue } = makeQueue(clock, { callsPerSecond: 2, burst: 4 });
    const starts: number[] = [];
    const calls = Array.from({ length: 6 }, (_, i) =>
      queue.submit(async () => {
        starts.push(clock.now());
        return i;
      }),
    );
    await Promise.all(calls);
    expect(queue.stats().completed).toBe(6);
    // first four consume the burst instantly
    expect(starts.slice(0, 4)).toEqual([1_000, 1_000, 1_000, 1_000]);
    // the fifth must wait for a refill: ≥ 1 token / (2 per second) = 500ms
    expect(starts[4]! - 1_000).toBeGreaterThanOrEqual(499);
    expect(starts[5]! - starts[4]!).toBeGreaterThanOrEqual(499);
    expect(clock.t).toBeGreaterThanOrEqual(1_000 + 1_000);
  });
});

describe('429 handling', () => {
  it('retries priority-0 calls in place after the server-provided wait', async () => {
    const { queue, events, clock } = makeQueue(new FakeClock(), { callsPerSecond: 100, burst: 100 });
    let attempts = 0;
    const startedAt = clock.now();
    const result = await queue.submit(
      async () => {
        attempts++;
        if (attempts === 1) {
          throw new ConnectorRateLimitError('429', 'discord', { retryAfterMs: 300, bucket: 'b1' });
        }
        return 'delivered';
      },
      { priority: PRIORITY.userMessage, bucket: 'b1' },
    );
    expect(result).toBe('delivered');
    expect(attempts).toBe(2);
    // the queue waited exactly the server hint before retrying
    expect(clock.t - startedAt).toBeGreaterThanOrEqual(300);
    expect(events).toEqual([{ bucket: 'b1', retryAfterMs: 300, global: false }]);
    expect(queue.stats().rateLimitedCount).toBe(1);
    expect(queue.stats().failed).toBe(0);
  });

  it('surfaces non-rate-limit failures to the caller', async () => {
    const { queue } = makeQueue(new FakeClock(), { callsPerSecond: 100, burst: 100 });
    await expect(
      queue.submit(async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(queue.stats()).toMatchObject({ completed: 0, failed: 1 });
  });

  it('respects global (platform-wide) 429s in the emitted event', async () => {
    const { queue, events } = makeQueue(new FakeClock(), { callsPerSecond: 100, burst: 100 });
    let attempts = 0;
    await queue.submit(
      async () => {
        attempts++;
        if (attempts === 1) throw new ConnectorRateLimitError('global 429', 'discord', { retryAfterMs: 10, global: true });
        return 'ok';
      },
      { priority: PRIORITY.interactive },
    );
    expect(events).toEqual([{ bucket: null, retryAfterMs: 10, global: true }]);
  });
});

describe('bucket-model admission', () => {
  it('waits until the platform bucket resets before dispatching', async () => {
    const clock = new FakeClock();
    clock.t = 1_700_000_000_000;
    const { queue } = makeQueue(clock, { callsPerSecond: 100, burst: 100 });
    // Discord-style headers: bucket b1 exhausted, resets in 10s
    queue.limits.update({
      'x-ratelimit-remaining': '0',
      'x-ratelimit-reset': '1700000010',
      'x-ratelimit-bucket': 'b1',
    });
    expect(queue.limits.isBlocked()).toBe(true);
    const dispatchedAt: number[] = [];
    await queue.submit(
      async () => {
        dispatchedAt.push(clock.now());
        return 'late';
      },
      { bucket: 'b1' },
    );
    expect(dispatchedAt[0]!).toBeGreaterThanOrEqual(1_700_000_010_000);
    expect(queue.stats().blockedForMs).toBe(0); // window rolled over by then
  });

  it('blockedForMs feeds health while a bucket is blocked', async () => {
    const clock = new FakeClock();
    clock.t = 1_700_000_000_000;
    const { queue } = makeQueue(clock, { callsPerSecond: 100, burst: 100 });
    queue.limits.update({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1700000005' });
    expect(queue.stats().blockedForMs).toBe(5_000);
    await queue.submit(async () => 1);
    expect(queue.stats().blockedForMs).toBe(0);
  });
});

describe('cancellation', () => {
  it('rejects pre-aborted submissions with CancelledError', async () => {
    const { queue } = makeQueue(new FakeClock(), { callsPerSecond: 100, burst: 100 });
    const controller = new AbortController();
    controller.abort();
    await expect(queue.submit(async () => 1, { signal: controller.signal })).rejects.toThrow(CancelledError);
  });

  it('rejects queued calls aborted while waiting for the bucket', async () => {
    const clock = new FakeClock();
    const { queue } = makeQueue(clock, { callsPerSecond: 1, burst: 1 });
    const controller = new AbortController();
    // first call consumes the burst token and holds the drain slot
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const first = queue.submit(async () => {
      await gate;
      return 'first';
    });
    const second = queue.submit(async () => 'second', { signal: controller.signal });
    controller.abort();
    release();
    await expect(first).resolves.toBe('first');
    await expect(second).rejects.toThrow(CancelledError);
    expect(queue.stats().failed).toBe(0); // cancelled ≠ failed
  });
});
