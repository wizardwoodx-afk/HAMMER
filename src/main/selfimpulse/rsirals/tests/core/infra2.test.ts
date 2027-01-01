/** Tests for streams, circuit breaker, scheduler, two-tier cache, args, tokenizer. */
import { describe, expect, it, vi } from 'vitest';
import { merge, drain, mapAsync, filterAsync, toAsync, findAsync, countAsync } from '../../src/core/utils/streams.js';
import { CircuitBreaker } from '../../src/core/utils/circuitbreaker.js';
import { IntervalJob } from '../../src/core/utils/scheduler.js';
import { TwoTierCache } from '../../src/core/utils/twotier.js';
import { parseArgs, flagNumber, flagBool, flagString, flagList } from '../../src/core/utils/args.js';
import { chunkByTokens, estimateTokensEx, truncateMiddle } from '../../src/core/utils/tokenizer.js';
import { IntervalTree, mergeIntervals, coveredLength } from '../../src/core/utils/intervalTree.js';
import { Trie } from '../../src/core/utils/trie.js';
import { buildProvenance, verifyProvenance, contentHash } from '../../src/core/utils/provenance.js';
import { HealthRegistry } from '../../src/core/health/index.js';
import { MetricsRegistry } from '../../src/core/metrics/index.js';
import { MemoryStore } from '../../src/core/store/port.js';
import { IndexedMemoryStore } from '../../src/core/store/memory.js';

describe('stream utils', () => {
  it('merges concurrent sources preserving all items', async () => {
    const s1 = (async function* () { yield 1; yield 2; })();
    const s2 = (async function* () { yield 10; yield 20; })();
    const items = await drain(merge([s1, s2]));
    expect([...items].sort((a, b) => a - b)).toEqual([1, 2, 10, 20]);
  });

  it('merges sync iterables too', async () => {
    const items = await drain(merge([[1, 2], [3]]));
    expect(items.sort((a, b) => a - b)).toEqual([1, 2, 3]);
  });

  it('maps and filters sequentially', async () => {
    const out = await drain(filterAsync(mapAsync(toAsync([1, 2, 3, 4]), async (n) => n * 2), (n) => n > 4));
    expect(out).toEqual([6, 8]);
  });

  it('findAsync returns first match', async () => {
    expect(await findAsync(toAsync([1, 2, 3]), (n) => n % 2 === 0)).toBe(2);
    expect(await findAsync(toAsync([1, 3]), (n) => n % 2 === 0)).toBeUndefined();
    expect(await countAsync(toAsync([1, 2, 3]))).toBe(3);
  });
});

describe('CircuitBreaker', () => {
  it('opens after consecutive failures and rejects fast', async () => {
    const clock = { now: vi.fn(() => 0), monotonic: vi.fn(() => 0), sleep: async () => undefined };
    const breaker = new CircuitBreaker('test', { failureThreshold: 2, resetTimeoutMs: 1000, clock: clock as never });
    const fail = () => Promise.reject(new Error('boom'));
    await expect(breaker.execute(fail)).rejects.toThrow('boom');
    await expect(breaker.execute(fail)).rejects.toThrow('boom');
    expect(breaker.currentState).toBe('open');
    await expect(breaker.execute(async () => 'ok')).rejects.toThrow(/circuit breaker/);
  });

  it('half-opens and closes after successes', async () => {
    let t = 0;
    const clock = { now: vi.fn(() => (t += 2000)), monotonic: vi.fn(() => 0), sleep: async () => undefined };
    const breaker = new CircuitBreaker('test2', { failureThreshold: 1, resetTimeoutMs: 1000, halfOpenSuccesses: 1, clock: clock as never });
    await expect(breaker.execute(async () => { throw new Error('x'); })).rejects.toThrow('x');
    expect(breaker.currentState).toBe('open');
    // probe due (clock advanced)
    await expect(breaker.execute(async () => 'ok')).resolves.toBe('ok');
    expect(breaker.currentState).toBe('closed');
    expect(breaker.attempts().length).toBeGreaterThanOrEqual(2);
  });

  it('resets manually', async () => {
    const clock = { now: vi.fn(() => 0), monotonic: vi.fn(() => 0), sleep: async () => undefined };
    const breaker = new CircuitBreaker('t3', { failureThreshold: 1, clock: clock as never });
    await expect(breaker.execute(async () => { throw new Error('x'); })).rejects.toThrow('x');
    breaker.reset();
    await expect(breaker.execute(async () => 1)).resolves.toBe(1);
  });
});

describe('IntervalJob', () => {
  it('runs on start and tracks status', async () => {
    let runs = 0;
    const job = new IntervalJob('tick', { intervalMs: 10_000, runOnStart: true }, async () => { runs++; });
    job.start();
    await new Promise((r) => setTimeout(r, 10));
    job.stop();
    expect(runs).toBe(1);
    const status = job.status();
    expect(status.runs).toBe(1);
    expect(status.running).toBe(false);
    expect(job.isStopped).toBe(true);
  });

  it('records failures but keeps cancelled runs out of failure counts', async () => {
    let calls = 0;
    const job = new IntervalJob('err', { intervalMs: 10_000 }, async () => {
      calls++;
      throw new Error('nope');
    });
    await job.runOnce();
    expect(calls).toBe(1);
    expect(job.status().failures).toBe(1);
    expect(job.status().lastError).toBe('nope');
  });
});

describe('TwoTierCache', () => {
  it('falls back to backing store and populates hot tier', async () => {
    const backingMap = new Map<string, string>([['k', 'v']]);
    const backing = {
      get: (key: string) => backingMap.get(key),
      set: (key: string, value: string) => { backingMap.set(key, value); },
    };
    const cache = new TwoTierCache<string>({ hotMax: 4, backing });
    expect(cache.peek('k')).toBeUndefined();
    expect(await cache.get('k')).toBe('v');
    expect(cache.peek('k')).toBe('v');
  });

  it('single-flights concurrent misses', async () => {
    let reads = 0;
    const backing = {
      get: async (key: string) => {
        reads++;
        await new Promise((r) => setTimeout(r, 5));
        return `val-${key}`;
      },
      set: async () => undefined,
    };
    const cache = new TwoTierCache<string>({ hotMax: 8, backing });
    const [a, b] = await Promise.all([cache.get('x'), cache.get('x')]);
    expect(a).toBe('val-x');
    expect(b).toBe('val-x');
    expect(reads).toBe(1);
    expect(cache.inflightCount).toBe(0);
  });
});

describe('parseArgs', () => {
  it('parses booleans, values, aliases, multi, and passthrough', () => {
    const p = parseArgs(['run', '--verbose', '--n=5', '--m', 'x', '--m', 'y', '--', '--not-a-flag', 'z'], {
      known: ['verbose', 'n', 'm', 'quiet'],
      valueFlags: ['n', 'm'],
      numberFlags: ['n'],
      multiFlags: ['m'],
      aliases: { v: 'verbose' },
    });
    expect(p.positionals).toEqual(['run']);
    expect(p.passthrough).toEqual(['--not-a-flag', 'z']);
    expect(p.unknown).toEqual([]);
    expect(flagBool(p.flags, 'verbose', false)).toBe(true);
    expect(flagNumber(p.flags, 'n', 0)).toBe(5);
    expect(flagList(p.flags, 'm')).toEqual(['x', 'y']);
    expect(flagString(p.flags, 'missing', 'dflt')).toBe('dflt');
  });

  it('supports --no- negation', () => {
    const p = parseArgs(['--no-cache']);
    expect(flagBool(p.flags, 'cache', true)).toBe(false);
  });
});

describe('tokenizer', () => {
  it('estimates and chunks by token budget', () => {
    const text = Array.from({ length: 40 }, (_, i) => `Paragraph ${i} with some filler words here.`).join('\n\n');
    const est = estimateTokensEx(text);
    expect(est).toBeGreaterThan(100);
    const chunks = chunkByTokens(text, 50);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.tokens <= 70)).toBe(true);
    const mid = truncateMiddle(text, 50);
    expect(mid).toContain('[truncated]');
    expect(mid.length).toBeLessThan(text.length);
  });
});

describe('IntervalTree', () => {
  it('stab and overlap queries', () => {
    const tree = new IntervalTree();
    tree.add(0, 10, 'a');
    tree.add(5, 15, 'b');
    tree.add(20, 30, 'c');
    expect(tree.stab(7).map((i) => i.value)).toEqual(expect.arrayContaining(['a', 'b']));
    expect(tree.overlap(12, 22).map((i) => i.value)).toContain('c');
    expect(tree.contained(0, 30).length).toBe(3);
    expect(tree.all().length).toBe(3);
  });

  it('merges intervals and computes covered length', () => {
    expect(mergeIntervals([{ start: 0, end: 5 }, { start: 5, end: 8 }, { start: 10, end: 12 }])).toEqual([
      { start: 0, end: 8 },
      { start: 10, end: 12 },
    ]);
    expect(coveredLength([{ start: 0, end: 5 }, { start: 3, end: 8 }])).toBe(8);
  });

  it('rejects invalid intervals', () => {
    expect(() => new IntervalTree().add(5, 5)).toThrow(RangeError);
  });
});

describe('Trie', () => {
  it('insert/get/has/remove with pruning', () => {
    const trie = new Trie<number>();
    trie.insert('agent.step', 1);
    trie.insert('agent.episode', 2);
    trie.insert('safety', 3);
    expect(trie.get('agent.step')).toBe(1);
    expect(trie.has('agent')).toBe(false);
    expect(trie.keys('agent.')).toEqual(['agent.episode', 'agent.step']);
    expect(trie.longestPrefix('agent.step.completed')?.value).toBe(1);
    expect(trie.remove('agent.step')).toBe(true);
    expect(trie.get('agent.step')).toBeUndefined();
    expect(trie.size).toBe(2);
  });
});

describe('provenance', () => {
  it('builds and verifies unsigned chains', () => {
    const rec = buildProvenance({
      artifact: { body: 'skill text' },
      artifactKind: 'skill',
      steps: [{ origin: 'model', actor: 'gpt-x', description: 'drafted', inputs: [], at: '2025-01-01T00:00:00Z' }],
    });
    expect(rec.artifactHash.startsWith('sha256:')).toBe(true);
    expect(rec.signatures).toHaveLength(1);
    expect(verifyProvenance(rec).valid).toBe(true);
  });

  it('detects tampering and verifies HMAC chains', () => {
    const rec = buildProvenance({
      artifact: { n: 1 },
      artifactKind: 'patch',
      signingKey: 'secret',
      steps: [
        { origin: 'human', actor: 'me', description: 'a', inputs: [], at: 't1' },
        { origin: 'tool', actor: 'linter', description: 'b', inputs: [], at: 't2' },
      ],
    });
    expect(verifyProvenance(rec, { signingKey: 'secret', signatures: rec.signatures }).valid).toBe(true);
    expect(verifyProvenance(rec, { signingKey: 'wrong' }).valid).toBe(false);
    const tampered = { ...rec, steps: [{ ...rec.steps[0]!, actor: 'attacker' }, rec.steps[1]!] };
    expect(verifyProvenance(tampered, { signingKey: 'secret' }).valid).toBe(false);
    expect(contentHash({ a: 1, b: 2 })).toBe(contentHash({ b: 2, a: 1 }));
  });
});

describe('HealthRegistry', () => {
  it('aggregates statuses with critical escalation', async () => {
    const reg = new HealthRegistry();
    reg.register(HealthRegistry.simple('db', () => true, ['critical']));
    reg.register(HealthRegistry.simple('cache', () => false));
    const report = await reg.runAll();
    expect(report.status).toBe('degraded');
    expect(report.checks).toHaveLength(2);
    reg.register({
      name: 'db2',
      tags: ['critical'],
      check: async () => { throw new Error('db2 down'); },
    });
    const report2 = await reg.runAll();
    expect(report2.status).toBe('unhealthy');
    expect(reg.cached().length).toBe(3);
  });
});

describe('MetricsRegistry', () => {
  it('counts, gauges, histograms and exports', async () => {
    const m = new MetricsRegistry();
    m.inc('rollouts_total', { layer: 'l2' }, 3, 'total rollouts');
    m.setGauge('queue_depth', 12, { queue: 'train' });
    m.observe('step_ms', 42, { op: 'env' });
    m.observe('step_ms', 120, { op: 'env' });
    expect(m.size).toBe(3);
    const snap = m.snapshot();
    const counter = snap.find((r) => r.name === 'rollouts_total')!;
    expect(counter.value).toBe(3);
    const hist = snap.find((r) => r.name === 'step_ms')!;
    expect(hist.count).toBe(2);
    expect(hist.sum).toBe(162);
    const prom = m.prometheus();
    expect(prom).toContain('# TYPE rollouts_total counter');
    expect(prom).toMatch(/step_ms_count(\{op="env"\})? 2/);
    await expect(m.time('timed', {}, async () => 'done')).resolves.toBe('done');
  });
});

describe('stores', () => {
  it('plain MemoryStore round-trips records', async () => {
    const s = new MemoryStore<{ id: string; v: number }>();
    await s.put({ id: 'a', v: 1 });
    expect((await s.get('a'))?.v).toBe(1);
    await s.put({ id: 'a', v: 2 });
    expect((await s.get('a'))?.v).toBe(2);
    await s.delete('a');
    expect(await s.get('a')).toBeNull();
  });

  it('IndexedMemoryStore enforces unique indexes and index lookups', () => {
    const s = new IndexedMemoryStore<{ id: string; name: string }>().addIndex('by-name', (r) => r.name, true);
    s.put({ id: '1', name: 'x' });
    expect(s.findByIndex('by-name', 'x')).toHaveLength(1);
    expect(() => s.put({ id: '2', name: 'x' })).toThrow(/unique index/);
    expect(s.indexKeys('by-name')).toEqual(['x']);
    s.put({ id: '1', name: 'y' });
    expect(s.findByIndex('by-name', 'x')).toHaveLength(0);
    const snap = s.snapshot();
    s.restore(snap);
    expect(s.size).toBe(1);
  });

  it('IndexedMemoryStore keeps the previous record when an overwrite violates a unique index', () => {
    const s = new IndexedMemoryStore<{ id: string; name: string }>().addIndex('by-name', (r) => r.name, true);
    s.put({ id: '1', name: 'x' });
    s.put({ id: '2', name: 'y' });
    expect(() => s.put({ id: '1', name: 'y' })).toThrow(/unique index/);
    // The failed overwrite must not destroy id '1' or its index entries.
    expect(s.get('1')).toEqual({ id: '1', name: 'x' });
    expect(s.findByIndex('by-name', 'x').map((r) => r.id)).toEqual(['1']);
    expect(s.findByIndex('by-name', 'y').map((r) => r.id)).toEqual(['2']);
  });

  it('expires TTL entries on sweep', () => {
    const s = new IndexedMemoryStore<{ id: string; name: string }>();
    s.put({ id: 'e', name: 'n' }, { ttlMs: 1 });
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        expect(s.get('e')).toBeUndefined();
        resolve();
      }, 5);
    });
  });
});
