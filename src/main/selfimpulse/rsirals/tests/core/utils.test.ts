/** Tests for retry, timeout, semaphore, cache, rate limiter, batch helpers. */
import { describe, expect, it, vi } from 'vitest';
import { retry, RetryExhaustedError } from '../../src/core/utils/retry.js';
import { withTimeout, runWithTimeout, TimeoutError, anyOf } from '../../src/core/utils/timeout.js';
import { Semaphore, KeyedMutex } from '../../src/core/utils/semaphore.js';
import { LruTtlCache } from '../../src/core/utils/cache.js';
import { TokenBucket, FixedWindowLimiter } from '../../src/core/utils/rateLimit.js';
import { chunk, pooledMap, Batcher } from '../../src/core/utils/batch.js';
import { topoSort, dependencyClosure, CycleError } from '../../src/core/utils/topo.js';
import { deepClone, deepMerge, deepEqual } from '../../src/core/utils/deepClone.js';

describe('retry', () => {
  it('returns on first success', async () => {
    const fn = vi.fn(async () => 42);
    await expect(retry(fn)).resolves.toBe(42);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('retries transient failures then succeeds', async () => {
    let calls = 0;
    const result = await retry(
      async () => {
        calls++;
        if (calls < 3) throw new Error('boom');
        return 'ok';
      },
      { attempts: 5, baseDelayMs: 1, jitter: 'none' },
    );
    expect(result).toBe('ok');
    expect(calls).toBe(3);
  });

  it('throws RetryExhaustedError after max attempts', async () => {
    const fn = async () => {
      throw new Error('always');
    };
    await expect(retry(fn, { attempts: 3, baseDelayMs: 1, jitter: 'none' })).rejects.toBeInstanceOf(RetryExhaustedError);
  });

  it('fails fast on non-retryable errors', async () => {
    let calls = 0;
    await expect(
      retry(
        async () => {
          calls++;
          throw new Error('fatal');
        },
        { attempts: 5, baseDelayMs: 1, retryable: () => false },
      ),
    ).rejects.toThrow('fatal');
    expect(calls).toBe(1);
  });

  it('respects abort signal immediately', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(retry(async () => 1, { signal: ac.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('timeout', () => {
  it('withTimeout resolves fast promises', async () => {
    await expect(withTimeout(Promise.resolve('x'), 100)).resolves.toBe('x');
  });

  it('withTimeout rejects with TimeoutError', async () => {
    await expect(withTimeout(new Promise(() => undefined), 20, 'slow')).rejects.toBeInstanceOf(TimeoutError);
  });

  it('runWithTimeout aborts the child signal', async () => {
    await expect(
      runWithTimeout(async (signal) => {
        await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
        return 1;
      }, 15),
    ).rejects.toBeInstanceOf(TimeoutError);
  });

  it('anyOf returns first success', async () => {
    const result = await anyOf([new Promise<string>((_, rej) => setTimeout(() => rej(new Error('x')), 50)), Promise.resolve('winner')], 200);
    expect(result).toBe('winner');
  });

  it('anyOf times out', async () => {
    await expect(anyOf([new Promise<string>(() => undefined)], 20)).rejects.toBeInstanceOf(TimeoutError);
  });
});

describe('semaphore', () => {
  it('bounds concurrency', async () => {
    const sem = new Semaphore(2);
    let running = 0;
    let peak = 0;
    await Promise.all(
      Array.from({ length: 6 }, () =>
        sem.withPermit(async () => {
          running++;
          peak = Math.max(peak, running);
          await new Promise((r) => setTimeout(r, 10));
          running--;
        }),
      ),
    );
    expect(peak).toBe(2);
  });

  it('is FIFO and releases correctly', async () => {
    const sem = new Semaphore(1);
    const order: number[] = [];
    const a = sem.acquire();
    const b = sem.acquire().then((rel) => {
      order.push(2);
      rel();
    });
    const relA = await a;
    relA();
    await b;
    const c = await sem.acquire();
    order.push(3);
    c();
    expect(order).toEqual([2, 3]);
  });

  it('mutex serializes keyed access', async () => {
    const km = new KeyedMutex<string>();
    const log: string[] = [];
    await Promise.all([
      km.withLock('a', async () => {
        log.push('a1');
        await new Promise((r) => setTimeout(r, 10));
        log.push('a2');
      }),
      km.withLock('a', async () => {
        log.push('b');
      }),
    ]);
    expect(log.indexOf('a2')).toBeLessThan(log.indexOf('b'));
  });
});

describe('LruTtlCache', () => {
  it('evicts least-recently-used beyond capacity', () => {
    let t = 0;
    const c = new LruTtlCache<string>({ maxEntries: 2, now: () => t++ });
    c.set('a', '1');
    c.set('b', '2');
    c.get('a'); // refresh a
    c.set('c', '3'); // evicts b
    expect(c.has('b')).toBe(false);
    expect(c.get('a')).toBe('1');
    expect(c.get('c')).toBe('3');
  });

  it('expires by TTL', () => {
    let t = 1000;
    const c = new LruTtlCache<string>({ ttlMs: 50, now: () => t });
    c.set('k', 'v');
    expect(c.get('k')).toBe('v');
    t += 100;
    expect(c.get('k')).toBeUndefined();
    expect(c.size).toBe(0);
  });

  it('single-flights concurrent loads', async () => {
    const c = new LruTtlCache<number>();
    let loads = 0;
    const loader = async () => {
      loads++;
      await new Promise((r) => setTimeout(r, 5));
      return 7;
    };
    const [r1, r2] = await Promise.all([c.getOrLoad('k', loader), c.getOrLoad('k', loader)]);
    expect(r1).toBe(7);
    expect(r2).toBe(7);
    expect(loads).toBe(1);
  });

  it('tracks hit/miss stats and eviction callbacks', () => {
    const evicted: string[] = [];
    const c = new LruTtlCache<string>({ maxEntries: 1, onEvict: (k) => evicted.push(k) });
    c.set('a', '1');
    c.set('b', '2');
    expect(evicted).toEqual(['a']);
    c.get('b');
    c.get('nope');
    expect(c.hits).toBe(1);
    expect(c.misses).toBe(1);
  });
});

describe('rate limiting', () => {
  it('token bucket allows burst then throttles', async () => {
    let t = 0;
    const b = new TokenBucket({ ratePerSecond: 1, burst: 2, now: () => t });
    expect(b.tryTake(2)).toBe(true);
    expect(b.tryTake(1)).toBe(false);
    t += 1000;
    expect(b.tryTake(1)).toBe(true);
  });

  it('fixed window counts and rolls', () => {
    let t = 0;
    const lim = new FixedWindowLimiter({ limit: 2, windowMs: 1000, now: () => t });
    expect(lim.tryAcquire()).toBe(true);
    expect(lim.tryAcquire()).toBe(true);
    expect(lim.tryAcquire()).toBe(false);
    expect(lim.retryAfterMs()).toBeGreaterThan(0);
    t += 1001;
    expect(lim.tryAcquire()).toBe(true);
  });
});

describe('batch', () => {
  it('chunks into fixed sizes', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(() => chunk([], 0)).toThrow(RangeError);
  });

  it('pooledMap preserves order with bounded concurrency', async () => {
    let running = 0;
    let peak = 0;
    const out = await pooledMap([1, 2, 3, 4, 5, 6], 2, async (n) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      return n * 10;
    });
    expect(out).toEqual([10, 20, 30, 40, 50, 60]);
    expect(peak).toBeLessThanOrEqual(2);
  });

  it('Batcher flushes on size and delay', async () => {
    vi.useFakeTimers();
    const flushed: number[][] = [];
    const b = new Batcher<number>({ maxItems: 2, maxDelayMs: 1000, onFlush: (items) => void flushed.push(items) });
    await b.add(1);
    await b.add(2);
    expect(flushed).toEqual([[1, 2]]);
    await b.add(3);
    await vi.advanceTimersByTimeAsync(1001);
    expect(flushed).toEqual([[1, 2], [3]]);
    await b.dispose();
    vi.useRealTimers();
  });

  it('Batcher captures a failing timer flush instead of an unhandled rejection', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const b = new Batcher<number>({
      maxItems: 10,
      maxDelayMs: 50,
      onFlush: async () => {
        calls++;
        throw new Error('flush failed');
      },
    });
    await b.add(1);
    await vi.advanceTimersByTimeAsync(51);
    expect(calls).toBe(1);
    expect((b.flushError as Error).message).toBe('flush failed');
    await b.dispose();
    vi.useRealTimers();
  });
});

describe('topo', () => {
  it('sorts a DAG deterministically', () => {
    const nodes = ['a', 'b', 'c', 'd'] as const;
    const deps = new Map([['c', ['a', 'b']], ['d', ['c']]]);
    expect(topoSort(nodes, deps)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('detects cycles', () => {
    const nodes = ['a', 'b'] as const;
    const deps = new Map([['a', ['b']], ['b', ['a']]]);
    expect(() => topoSort(nodes, deps)).toThrow(CycleError);
  });

  it('computes transitive closure', () => {
    const deps = new Map([['d', ['c']], ['c', ['b']], ['b', ['a']]]);
    expect(dependencyClosure('d', deps).sort()).toEqual(['a', 'b', 'c']);
  });
});

describe('deepClone/merge/equal', () => {
  it('deep clones without sharing references', () => {
    const src = { a: { b: [1, 2] } };
    const copy = deepClone(src);
    copy.a.b.push(3);
    expect(src.a.b).toEqual([1, 2]);
  });

  it('deepMerge overlays nested objects and replaces arrays', () => {
    const base = { a: { x: 1, y: 2 }, list: [1, 2], keep: true };
    const merged = deepMerge(base, { a: { y: 3 }, list: [9] });
    expect(merged).toEqual({ a: { x: 1, y: 3 }, list: [9], keep: true });
    expect(base.a.y).toBe(2);
  });

  it('deepMerge never lets untrusted keys reach Object.prototype', () => {
    // JSON.parse (unlike an object literal) creates an OWN __proto__ key, so
    // this is exactly the shape a config file can carry.
    const hostile = JSON.parse('{"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"alsoPolluted":"yes"}},"safe":1}') as Record<string, unknown>;
    const merged = deepMerge({}, hostile);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(({} as Record<string, unknown>).alsoPolluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(merged, '__proto__')).toBe(false);
    expect(merged.safe).toBe(1);
  });

  it('deepEqual is order-insensitive for objects', () => {
    expect(deepEqual({ a: 1, b: { c: 2 } }, { b: { c: 2 }, a: 1 })).toBe(true);
    expect(deepEqual([1, 2], [2, 1])).toBe(false);
    expect(deepEqual({ a: 1 }, { a: 1, b: undefined })).toBe(false);
  });
});
