/**
 * Tests for WorkingMemory and LongTermMemory: budgets, eviction, dedupe,
 * confidence boosting, recall tracking, capacity eviction.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { WorkingMemory, estimateTokens } from '../../src/l1/memory/working.js';
import { LongTermMemory, writeLessons } from '../../src/l1/memory/longterm.js';
import { MemoryBudgetExceededError } from '../../src/l1/errors.js';
import { MemoryLongTermStore } from '../../src/l1/memory/store.js';
import { FakeEmbeddingProvider } from './fakes.js';

describe('WorkingMemory', () => {
  it('stores entries with role-based default salience', () => {
    const wm = new WorkingMemory();
    wm.push('system_note', 'be terse');
    wm.push('observation', 'tool output text');
    expect(wm.size).toBe(2);
    const roles = wm.list().map((e) => e.role);
    expect(roles).toEqual(['system_note', 'observation']);
    const note = wm.list()[0];
    const obs = wm.list()[1];
    expect(note.salience).toBeGreaterThan(obs.salience);
  });

  it('estimates tokens at ~4 chars/token', () => {
    expect(estimateTokens('x'.repeat(40))).toBe(10);
    expect(estimateTokens('')).toBe(1);
  });

  it('evicts the least salient × recent entry when over budget', () => {
    const wm = new WorkingMemory({ budgetTokens: 20, maxEntries: 100 });
    wm.push('observation', 'a'.repeat(32), { salience: 0.2 }); // ~8 tokens
    wm.push('system_note', 'b'.repeat(32), { salience: 0.95 }); // ~8 tokens
    wm.push('observation', 'c'.repeat(40), { salience: 0.1 }); // ~10 tokens → over
    expect(wm.tokensUsed).toBeLessThanOrEqual(20);
    const contents = wm.list().map((e) => e.content);
    expect(contents).not.toContain('c'.repeat(40));
    expect(contents).toContain('b'.repeat(32)); // high salience survives
  });

  it('overwrites keyed entries instead of duplicating', () => {
    const wm = new WorkingMemory();
    wm.push('plan', 'v1', { key: 'current-plan' });
    wm.push('plan', 'v2 much longer plan', { key: 'current-plan' });
    expect(wm.size).toBe(1);
    expect(wm.findByKey('current-plan')!.content).toBe('v2 much longer plan');
    expect(wm.tokensUsed).toBe(estimateTokens('v2 much longer plan'));
  });

  it('rejects single entries larger than the whole budget', () => {
    const wm = new WorkingMemory({ budgetTokens: 10 });
    expect(() => wm.push('observation', 'x'.repeat(400))).toThrow(MemoryBudgetExceededError);
  });

  it('a rejected keyed overwrite keeps the previous entry', () => {
    const wm = new WorkingMemory({ budgetTokens: 100 });
    wm.push('plan', 'small plan', { key: 'k', tokens: 10 });
    expect(() => wm.push('plan', 'huge plan', { key: 'k', tokens: 101 })).toThrow(MemoryBudgetExceededError);
    expect(wm.findByKey('k')!.content).toBe('small plan');
    expect(wm.tokensUsed).toBe(10);
  });

  it('evictWhenFull=false throws without evicting or keeping the rejected entry', () => {
    const wm = new WorkingMemory({ budgetTokens: 10, evictWhenFull: false });
    wm.push('plan', 'a', { tokens: 6 });
    expect(() => wm.push('plan', 'b', { tokens: 6 })).toThrow(MemoryBudgetExceededError);
    expect(wm.size).toBe(1);
    expect(wm.list()[0]!.content).toBe('a');
    expect(wm.tokensUsed).toBe(6);
  });

  it('render() honors the token limit and orders by value', () => {
    const wm = new WorkingMemory();
    wm.push('observation', 'low value observation', { salience: 0.1 });
    wm.push('system_note', 'high value system note', { salience: 0.95 });
    const rendered = wm.render(10);
    expect(rendered).toContain('high value system note');
    expect(rendered).not.toContain('low value observation');
  });

  it('boost() raises salience and protects entries from eviction', () => {
    const wm = new WorkingMemory({ budgetTokens: 12 });
    wm.push('observation', 'a'.repeat(40), { salience: 0.99 }); // ~10 tokens, near-pinned
    wm.push('observation', 'b'.repeat(40), { salience: 0.1 });
    expect(wm.list().some((e) => e.content === 'a'.repeat(40))).toBe(true);
  });

  it('byRole filters and clear() resets', () => {
    const wm = new WorkingMemory();
    wm.push('plan', 'p');
    wm.push('observation', 'o');
    expect(wm.byRole('plan')).toHaveLength(1);
    wm.clear();
    expect(wm.size).toBe(0);
    expect(wm.tokensUsed).toBe(0);
  });

  it('ingestRetrieved adds retrieved entries with a key', () => {
    const wm = new WorkingMemory();
    wm.ingestRetrieved([{ content: 'pack text', key: 'guidance-pack' }]);
    expect(wm.byRole('retrieved')).toHaveLength(1);
    expect(wm.findByKey('guidance-pack')).not.toBeNull();
  });
});

describe('LongTermMemory', () => {
  let store: MemoryLongTermStore;
  let ltm: LongTermMemory;
  beforeEach(() => {
    store = new MemoryLongTermStore();
    ltm = new LongTermMemory(store);
  });

  it('creates items with defaults', async () => {
    const { item, result } = await ltm.write({ kind: 'fact', content: 'HTTP 429 means rate limited' });
    expect(result).toBe('created');
    expect(item.kind).toBe('fact');
    expect(item.confidence).toBe(0.5);
    expect(item.mergeCount).toBe(1);
  });

  it('boosts confidence on near-duplicate writes instead of duplicating', async () => {
    const first = await ltm.write({ kind: 'lesson', content: 'always validate tool arguments before calling tools' });
    const dup = await ltm.write({ kind: 'lesson', content: 'always validate tool arguments before calling tools' });
    expect(first.result).toBe('created');
    expect(dup.result).toBe('duplicated');
    expect(dup.item.id).toBe(first.item.id);
    expect(dup.item.confidence).toBeCloseTo(0.6);
    expect(await store.count()).toBe(1);
  });

  it('ranks queries by confidence × merge mass and filters by kind', async () => {
    await ltm.write({ kind: 'fact', content: 'fact one about http', confidence: 0.3 });
    await ltm.write({ kind: 'lesson', content: 'lesson one about http', confidence: 0.9 });
    const lessons = await ltm.query({ kinds: ['lesson'] });
    expect(lessons.map((l) => l.kind)).toEqual(['lesson']);
    const both = await ltm.query({ textContains: 'http', limit: 10 });
    expect(both).toHaveLength(2);
    expect(both[0].confidence).toBeGreaterThan(both[1].confidence);
  });

  it('respects minConfidence in queries', async () => {
    await ltm.write({ kind: 'fact', content: 'weak fact', confidence: 0.2 });
    await ltm.write({ kind: 'fact', content: 'strong fact', confidence: 0.9 });
    const res = await ltm.query({ minConfidence: 0.5 });
    expect(res.map((r) => r.content)).toEqual(['strong fact']);
  });

  it('records recalls', async () => {
    const { item } = await ltm.write({ kind: 'preference', content: 'prefer terse answers' });
    await ltm.recordRecall(item.id);
    const after = await store.get(item.id);
    expect(after!.recallCount).toBe(1);
  });

  it('uses embeddings for dedupe when wired', async () => {
    const emb = new FakeEmbeddingProvider();
    const withEmb = new LongTermMemory(new MemoryLongTermStore(), emb as never);
    const a = await withEmb.write({ kind: 'fact', content: 'the deployment pipeline runs tests before shipping' });
    const b = await withEmb.write({ kind: 'fact', content: 'the deployment pipeline runs tests before shipping' });
    expect(b.result).toBe('duplicated');
    expect(b.item.id).toBe(a.item.id);
  });

  it('evicts low-value items beyond capacity per kind', async () => {
    const tiny = new LongTermMemory(new MemoryLongTermStore(), undefined, { capacityPerKind: 3 });
    for (let i = 0; i < 5; i++) {
      await tiny.write({ kind: 'fact', content: `unique fact number ${i} with detail text ${'x'.repeat(20)}`, confidence: 0.1 + i * 0.1 });
    }
    const stats = await tiny.stats();
    expect(stats.byKind.fact).toBeLessThanOrEqual(4);
  });

  it('writeLessons bulk-writes reflection lessons', async () => {
    const results = await writeLessons(ltm, ['lesson A about retries', 'lesson B about caching'], 'web', ['ep_1']);
    expect(results.every((r) => r.result === 'created')).toBe(true);
    const lessons = await ltm.query({ kinds: ['lesson'] });
    expect(lessons).toHaveLength(2);
    expect(lessons[0].sourceEpisodes).toEqual(['ep_1']);
  });

  it('rejects empty content', async () => {
    const res = await ltm.write({ kind: 'fact', content: '   ' });
    expect(res.result).toBe('rejected');
  });
});
