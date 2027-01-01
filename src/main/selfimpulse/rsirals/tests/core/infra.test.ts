/** Tests for async primitives, object paths, bloom filter, priority queue, stores, budgets, metrics, skillmatch, config validation, error codes, trace context. */
import { describe, expect, it } from 'vitest';
import { AsyncQueue, Latch, TaskRunner, Deferred, lazyAsync } from '../../src/core/utils/async.js';
import { getPath, setPath, deletePath, flatten, unflatten, pick, omit, groupBy } from '../../src/core/utils/object.js';
import { BloomFilter } from '../../src/core/utils/bloom.js';
import { PriorityQueue, minHeapByScore, maxHeapByScore } from '../../src/core/utils/priorityqueue.js';
import { MemoryStore, MemoryAppendLog } from '../../src/core/store/port.js';
import { BudgetLedger } from '../../src/core/types/budget.js';
import { Counters, Histogram, METRIC_CATALOG } from '../../src/core/types/metrics.js';
import { scoreSkill, rankMatches, SkillQuerySchema } from '../../src/core/types/skillmatch.js';
import { makeSkill } from '../../src/core/types/skill.js';
import { sha256Short } from '../../src/core/utils/crypto.js';
import { jaccard } from '../../src/core/utils/text.js';
import { validateRelations, checkRelations } from '../../src/core/config/validate.js';
import { classifyStatus, classifyUnknown } from '../../src/core/errors/codes.js';
import { withNewTrace, withTrace, currentTraceId, withDerivedTrace, currentTrace } from '../../src/core/logging/context.js';
import { loadConfig } from '../../src/core/config/loader.js';
import { RsiralsError } from '../../src/core/errors/index.js';

describe('async primitives', () => {
  it('Deferred resolves once', async () => {
    const d = new Deferred<number>();
    d.resolve(1);
    d.resolve(2);
    await expect(d.promise).resolves.toBe(1);
    expect(d.settled).toBe(true);
  });

  it('AsyncQueue FIFO + close semantics', async () => {
    const q = new AsyncQueue<number>(10);
    await q.push(1);
    q.tryPush(2);
    expect(q.size).toBe(2);
    q.close();
    expect(q.isClosed).toBe(true);
    expect(q.tryPush(3)).toBe(false);
    expect(await q.take()).toBe(1);
    expect(await q.take()).toBe(2);
    expect(await q.take()).toBeUndefined();
  });

  it('AsyncQueue bounded push blocks until take', async () => {
    const q = new AsyncQueue<number>(1);
    await q.push(1);
    let pushed = false;
    const p = q.push(2).then(() => { pushed = true; });
    await new Promise((r) => setTimeout(r, 10));
    expect(pushed).toBe(false);
    expect(await q.take()).toBe(1);
    await p;
    expect(pushed).toBe(true);
  });

  it('Latch gates waiters', async () => {
    const latch = new Latch();
    let opened = false;
    const p = latch.wait().then(() => { opened = true; });
    await new Promise((r) => setTimeout(r, 5));
    expect(opened).toBe(false);
    latch.open();
    await p;
    expect(opened).toBe(true);
    await latch.wait(); // immediate
  });

  it('TaskRunner bounds concurrency and drains', async () => {
    const runner = new TaskRunner(2);
    let running = 0;
    let peak = 0;
    const results = await Promise.all(
      [1, 2, 3, 4].map((n) => runner.submit(async () => {
        running++;
        peak = Math.max(peak, running);
        await new Promise((r) => setTimeout(r, 5));
        running--;
        return n * 2;
      })),
    );
    await runner.drain();
    expect(results).toEqual([2, 4, 6, 8]);
    expect(peak).toBeLessThanOrEqual(2);
  });

  it('lazyAsync memoizes success and retries failures', async () => {
    let calls = 0;
    const failing = lazyAsync(async () => {
      calls++;
      throw new Error('x');
    });
    await expect(failing()).rejects.toThrow('x');
    await expect(failing()).rejects.toThrow('x');
    expect(calls).toBe(2);
  });
});

describe('object paths', () => {
  it('get/set/delete nested paths', () => {
    const obj: Record<string, unknown> = {};
    setPath(obj, 'a.b.c', 1);
    expect(getPath(obj, 'a.b.c')).toBe(1);
    expect(getPath(obj, 'a.b.x')).toBeUndefined();
    expect(getPath(null, 'x')).toBeUndefined();
    expect(deletePath(obj, 'a.b.c')).toBe(true);
    expect(getPath(obj, 'a.b.c')).toBeUndefined();
    expect(deletePath(obj, 'missing.path')).toBe(false);
  });

  it('set/delete paths refuse prototype-reaching segments', () => {
    const obj: Record<string, unknown> = {};
    expect(() => setPath(obj, '__proto__.polluted', 'yes')).toThrow(/unsafe object path/);
    expect(() => setPath(obj, 'a.constructor.prototype.polluted', 'yes')).toThrow(/unsafe object path/);
    expect(() => deletePath(obj, '__proto__.toString')).toThrow(/unsafe object path/);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(typeof Object.prototype.toString).toBe('function');
    // unflatten goes through setPath and must be guarded too.
    expect(() => unflatten({ '__proto__.polluted': 'yes' })).toThrow(/unsafe object path/);
  });

  it('flatten/unflatten round-trip', () => {
    const src = { a: { b: 1, c: [2, { d: 3 }] }, e: 4 };
    const flat = flatten(src);
    expect(flat['a.b']).toBe(1);
    expect(flat['a.c.1.d']).toBe(3);
    expect(flatten(unflatten(flat))).toEqual(flat); // arrays re-expand to indexed keys
  });

  it('pick/omit/groupBy', () => {
    expect(pick({ a: 1, b: 2 } as Record<string, unknown>, ['a', 'z'])).toEqual({ a: 1 });
    expect(omit({ a: 1, b: 2 } as Record<string, unknown>, ['b'])).toEqual({ a: 1 });
    expect(groupBy([1, 2, 3, 4], (n) => (n % 2 === 0 ? 'even' : 'odd'))).toEqual({ odd: [1, 3], even: [2, 4] });
  });

  it('groupBy keeps a __proto__ key as data and never pollutes Object.prototype', () => {
    const grouped = groupBy(['__proto__', '__proto__', 'ok'], (k) => k);
    expect(Object.getPrototypeOf(grouped)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(grouped, '__proto__')).toBe(true);
    expect((grouped as Record<string, string[]>)['__proto__']).toEqual(['__proto__', '__proto__']);
    // The old `out[k] ??= []` pushed onto Object.prototype itself.
    expect(({} as Record<string, unknown>)[0]).toBeUndefined();
  });
});

describe('bloom filter', () => {
  it('never has false negatives; state round-trips', () => {
    const f = new BloomFilter(1000, 0.01);
    const items = Array.from({ length: 500 }, (_, i) => `item-${i}`);
    for (const i of items) f.add(i);
    for (const i of items) expect(f.mightContain(i)).toBe(true);
    expect(f.count).toBe(500);
    const restored = BloomFilter.fromState(f.toState());
    for (const i of items) expect(restored.mightContain(i)).toBe(true);
  });
});

describe('priority queue', () => {
  it('pops in comparator order', () => {
    const pq = minHeapByScore<{ n: number }>((x) => x.n);
    for (const n of [5, 1, 3, 2, 4]) pq.push({ n });
    expect(pq.drain().map((x) => x.n)).toEqual([1, 2, 3, 4, 5]);
    const maxPq = maxHeapByScore<{ n: number }>((x) => x.n);
    for (const n of [5, 1, 3]) maxPq.push({ n });
    expect(maxPq.pop()!.n).toBe(5);
    expect(maxHeapByScore<number>((x) => x).isEmpty()).toBe(true);
    expect(new PriorityQueue<number>({ compare: (a, b) => a - b }).peek()).toBeUndefined();
  });
});

describe('stores', () => {
  it('MemoryStore CRUD + filters', async () => {
    const s = new MemoryStore<{ id: string; v: number }>();
    await s.put({ id: 'a', v: 1 });
    await s.put({ id: 'b', v: 2 });
    expect(await s.get('a')).toEqual({ id: 'a', v: 1 });
    expect(await s.get('z')).toBeNull();
    expect(await s.list((e) => e.v > 1)).toHaveLength(1);
    expect(await s.count()).toBe(2);
    expect(await s.delete('a')).toBe(true);
    expect(await s.delete('a')).toBe(false);
    await s.close();
  });

  it('MemoryAppendLog sequences and verifies', async () => {
    const log = new MemoryAppendLog<{ kind: string; seq?: number }>(() => ({ ok: true }));
    expect(await log.append({ kind: 'a' })).toBe(0);
    expect(await log.append({ kind: 'b' })).toBe(1);
    expect(await log.latestSeq()).toBe(1);
    const fromOne = await log.readFrom(1);
    expect(fromOne).toHaveLength(1);
    const v = await log.verify();
    expect(v).toMatchObject({ ok: true, checked: 2 });
  });
});

describe('budget ledger', () => {
  it('exhausts on tokens, cost and duration; fires listeners once', () => {
    const t = 0;
    const ledger = new BudgetLedger({ maxInputTokens: 10, maxOutputTokens: 10, maxDurationMs: 100, maxCostUsd: 1 }, t);
    const fired: string[] = [];
    ledger.onExhausted((r) => fired.push(r));
    expect(ledger.recordUsage(5, 5, 0, t)).toBe(true);
    expect(ledger.exhausted).toBe(false);
    expect(ledger.recordUsage(6, 0, 0, t)).toBe(false); // 11 > 10 -> exhausted
    expect(ledger.exhausted).toBe(true);
    expect(fired).toEqual(['input-token-budget']);
    // cost-based
    const l2 = new BudgetLedger({ maxInputTokens: 1000, maxOutputTokens: 1000, maxDurationMs: 1000, maxCostUsd: 1 }, 0);
    l2.recordUsage(0, 0, 2, 1);
    expect(l2.reason).toBe('cost-budget');
    // duration-based
    const l3 = new BudgetLedger({ maxInputTokens: 1000, maxOutputTokens: 1000, maxDurationMs: 10, maxCostUsd: 0 }, 0);
    expect(l3.checkExhausted(50)).toBe(true);
    expect(l3.reason).toBe('duration-budget');
    const snap = l3.snapshot(50);
    expect(snap.exhausted).toBe(true);
    void t;
  });
});

describe('metrics', () => {
  it('counters accumulate', () => {
    const c = new Counters();
    c.add('x');
    c.add('x', 2);
    expect(c.get('x')).toBe(3);
    expect(c.snapshot()).toEqual({ x: 3 });
    c.reset();
    expect(c.get('x')).toBe(0);
  });

  it('histogram buckets linear + exponential specs', () => {
    const linear = new Histogram({ name: 'h1', kind: 'histogram', histogram: { kind: 'linear', start: 0, width: 1, count: 5 } });
    for (const v of [0.5, 1.5, 2.5, 10]) linear.observe(v);
    const snap = linear.snapshot();
    expect(snap.counts).toEqual([1, 1, 1, 0, 1]); // 10 clamps into last bucket
    expect(snap.total).toBe(4);
    const exp = new Histogram({ name: 'h2', kind: 'histogram', histogram: { kind: 'exponential', start: 1, factor: 2, count: 4 } });
    exp.observe(3); // bucket 1 (2-4)
    expect(exp.snapshot().counts).toEqual([0, 1, 0, 0]);
    expect(METRIC_CATALOG.length).toBeGreaterThan(5);
  });
});

describe('skillmatch', () => {
  const skill = makeSkill({
    name: 'retry-on-429',
    description: 'Retry with backoff on rate limits',
    kind: 'heuristic',
    body: 'When a tool returns 429, retry after delay.',
    triggers: [{ when: 'rate limit error occurred', toolName: 'http-fetch' }],
    utility: 0.8,
    contentHash: sha256Short('retry-on-429'),
  });

  it('scores and ranks matches with lexical signals', () => {
    const query = SkillQuerySchema.parse({ task: 'handle rate limit retry on 429', toolName: 'http-fetch', topK: 3, threshold: 0.3 });
    const match = scoreSkill(skill, query, {}, jaccard);
    expect(match.score).toBeGreaterThan(0.3);
    expect(match.triggerScore).toBeGreaterThan(0);
    const ranked = rankMatches([match, { ...match, score: 0.1, skill: { ...skill, id: 'other' } }], query);
    expect(ranked[0]!.skill.id).toBe(skill.id);
    expect(ranked).toHaveLength(1); // 0.1 below threshold
  });

  it('embedding presence shifts weights without crashing', () => {
    const query = SkillQuerySchema.parse({ task: 'retry logic' });
    const withEmb = scoreSkill(skill, query, { embeddingScore: 0.9 }, jaccard);
    expect(withEmb.embeddingScore).toBe(0.9);
    expect(withEmb.score).toBeGreaterThan(0);
  });
});

describe('config relational validation', () => {
  it('passes on defaults and catches weight-sum drift', () => {
    const { config, flags } = loadConfig({ env: {} });
    expect(checkRelations(config, flags)).toEqual([]);
    const bad = structuredClone(config) as typeof config;
    bad.l2.reward.successWeight = 0.9;
    const issues = checkRelations(bad, flags);
    expect(issues.some((i) => i.path === 'l2.reward')).toBe(true);
    expect(() => validateRelations(bad, flags)).toThrow(RsiralsError);
  });

  it('catches missing teacher model and disabled HITL conflict', () => {
    const { config, flags } = loadConfig({ env: {}, fileContents: '{"flags":{"distillation":true,"hitlApprovals":false},"l3":{"distillation":{"teacherModel":"teacher"}}}' });
    const issues = checkRelations(config, flags);
    expect(issues.some((i) => i.path === 'l3.distillation.teacherModel')).toBe(true);
    expect(issues.some((i) => i.path === 'safety.approvals')).toBe(true);
  });
});

describe('error codes', () => {
  it('classifies statuses and unknown errors', () => {
    expect(classifyStatus(429).retryable).toBe(true);
    expect(classifyStatus(401).retryable).toBe(false);
    expect(classifyStatus(undefined).retryable).toBe(true);
    expect(classifyStatus(200).code).toBe('UNCLASSIFIED');
    expect(classifyUnknown(new DOMException('x', 'AbortError')).code).toBe('CANCELLED');
    expect(classifyUnknown(new Error('ECONNRESET while streaming')).retryable).toBe(true);
    expect(classifyUnknown(new Error('ENOENT: no file')).code).toBe('STORE_FAILURE');
  });
});

describe('trace context', () => {
  it('propagates trace ids through nested async scopes', async () => {
    await withNewTrace(async () => {
      const outer = currentTraceId();
      expect(outer).not.toBe('untraced');
      await new Promise((r) => setTimeout(r, 1));
      expect(currentTraceId()).toBe(outer);
      withDerivedTrace(() => {
        expect(currentTrace()?.spanId).toBeDefined();
        expect(currentTraceId()).toBe(outer);
      }, 'span-1');
    });
    expect(currentTraceId()).toBe('untraced');
  });

  it('withTrace pins an explicit context', () => {
    withTrace({ traceId: 't-fixed', attrs: { a: 1 } }, () => {
      expect(currentTraceId()).toBe('t-fixed');
      expect(currentTrace()?.attrs.a).toBe(1);
    });
  });

  it('currentTrace is undefined outside traces', () => {
    expect(currentTrace()).toBeUndefined();
  });
});
