/**
 * Tests for EmbeddingIndex (normalized cosine top-k, capacity eviction,
 * revision tracking, dump/load round-trip) and EmbeddingCache.
 */
import { describe, it, expect } from 'vitest';
import { EmbeddingIndex, EmbeddingCache } from '../../src/l1/skill-library/embedding-index.js';

describe('EmbeddingIndex', () => {
  it('returns nearest vectors by cosine with normalized scores', () => {
    const idx = new EmbeddingIndex();
    idx.upsert('http', [1, 0, 0]);
    idx.upsert('shell', [0, 1, 0]);
    idx.upsert('mixed', [1, 1, 0]);
    const matches = idx.search([1, 0, 0], 3);
    expect(matches[0].id).toBe('http');
    expect(matches[0].score).toBeCloseTo(1, 5);
    expect(matches[1].id).toBe('mixed');
    expect(matches[1].score).toBeGreaterThan(0.7);
    expect(matches[2].id).toBe('shell');
    expect(matches[2].score).toBeLessThan(0.01);
  });

  it('respects minScore and k', () => {
    const idx = new EmbeddingIndex();
    idx.upsert('a', [1, 0]);
    idx.upsert('b', [0, 1]);
    expect(idx.search([1, 0], 5, 0.9)).toHaveLength(1);
    expect(idx.search([1, 0], 1)).toHaveLength(1);
  });

  it('evicts oldest beyond capacity and tracks revisions', () => {
    const idx = new EmbeddingIndex({ capacity: 2 });
    idx.upsert('a', [1]);
    idx.upsert('b', [1]);
    const revBefore = idx.revisionCount;
    idx.upsert('c', [1]);
    expect(idx.size).toBe(2);
    expect(idx.has('a')).toBe(false);
    expect(idx.revisionCount).toBeGreaterThan(revBefore);
  });

  it('remove/clear mutate and bump the revision', () => {
    const idx = new EmbeddingIndex();
    idx.upsert('a', [1, 2]);
    expect(idx.remove('a')).toBe(true);
    expect(idx.remove('a')).toBe(false);
    expect(idx.size).toBe(0);
    idx.upsert('b', [1]);
    idx.clear();
    expect(idx.size).toBe(0);
    expect(idx.revisionCount).toBe(4);
  });

  it('dump/load round-trips vectors', () => {
    const idx = new EmbeddingIndex();
    idx.upsert('x', [0.5, 0.5]);
    idx.upsert('y', [1, 0]);
    const dump = idx.dump();
    const restored = new EmbeddingIndex();
    restored.load(dump);
    expect(restored.size).toBe(2);
    expect(restored.get('x')).toEqual([0.5, 0.5]);
    expect(restored.search([1, 0], 1)[0].id).toBe('y');
  });

  it('handles zero vectors and empty index gracefully', () => {
    const idx = new EmbeddingIndex();
    expect(idx.search([1, 0], 3)).toEqual([]);
    idx.upsert('zero', [0, 0, 0]);
    expect(() => idx.search([1, 0, 0], 1)).not.toThrow();
  });
});

describe('EmbeddingCache', () => {
  it('caches repeated texts and preserves order', async () => {
    const calls: string[][] = [];
    const cache = new EmbeddingCache(async (texts) => {
      calls.push(texts);
      return { ok: true as const, value: texts.map((t) => [t.length, 1]) };
    });
    const first = await cache.embed(['abc', 'defgh', 'abc']);
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error('unreachable');
    expect(first.value).toEqual([[3, 1], [5, 1], [3, 1]]);
    expect(calls).toEqual([['abc', 'defgh']]); // 'abc' embedded once
    expect(cache.misses).toBe(2);
    expect(cache.hits).toBe(1);
    const second = await cache.embed(['abc']);
    if (!second.ok) throw new Error('unreachable');
    expect(second.value).toEqual([[3, 1]]);
    expect(calls).toHaveLength(1);
    expect(cache.hits).toBe(2);
  });

  it('propagates provider errors without caching them', async () => {
    let fail = true;
    const cache = new EmbeddingCache(async () => {
      if (fail) return { ok: false as const, error: 'provider-down' };
      return { ok: true as const, value: [[1]] };
    });
    const res = await cache.embed(['a']);
    expect(res.ok).toBe(false);
    fail = false;
    const retry = await cache.embed(['a']);
    expect(retry.ok).toBe(true);
  });

  it('clear resets stats', async () => {
    const cache = new EmbeddingCache(async (texts) => ({ ok: true as const, value: texts.map((t) => [t.length]) }));
    await cache.embed(['hello']);
    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.hits).toBe(0);
    expect(cache.misses).toBe(0);
  });
});
