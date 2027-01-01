/**
 * Tests for the forgetting policy: TTL eviction, recency-decayed value floor,
 * interference shadowing, demote-instead-of-delete mode and bounded sweeps.
 */
import { describe, it, expect } from 'vitest';
import { ForgettingSweep, memoryValue, forgettingSummary } from '../../src/l1/memory/forgetting.js';
import { MemoryLongTermStore } from '../../src/l1/memory/store.js';
import type { MemoryItem } from '../../src/l1/schemas/memory.js';

function item(overrides: Partial<MemoryItem> & { id: string }): MemoryItem {
  const now = new Date().toISOString();
  return {
    kind: 'lesson',
    content: `content for ${overrides.id}`,
    confidence: 0.5,
    recallCount: 0,
    mergeCount: 1,
    sourceEpisodes: [],
    createdAt: now,
    updatedAt: now,
    pinned: false,
    embedding: [],
    ...overrides,
  };
}

describe('memoryValue', () => {
  it('decays with age and scales with confidence and recall mass', () => {
    const nowMs = Date.now();
    const fresh = memoryValue(item({ id: 'a', confidence: 1, createdAt: new Date().toISOString() }), nowMs, 21);
    const ancient = memoryValue(item({ id: 'b', confidence: 1, createdAt: new Date(nowMs - 200 * 86_400_000).toISOString() }), nowMs, 21);
    expect(fresh).toBeGreaterThan(ancient);
    expect(ancient).toBeLessThan(0.5);
  });
});

describe('ForgettingSweep', () => {
  it('evicts items past the TTL, sparing pinned ones', async () => {
    const store = new MemoryLongTermStore();
    const old = item({ id: 'old', createdAt: '2020-01-01T00:00:00.000Z', updatedAt: '2020-01-01T00:00:00.000Z' });
    const oldPinned = item({ id: 'old-pinned', createdAt: '2020-01-01T00:00:00.000Z', updatedAt: '2020-01-01T00:00:00.000Z', pinned: true });
    const fresh = item({ id: 'fresh' });
    for (const m of [old, oldPinned, fresh]) await store.upsert(m);
    const report = await new ForgettingSweep(store, { ttlBefore: '2025-01-01T00:00:00.000Z' }).sweep();
    expect(report.ttlEvicted).toEqual(['old']);
    expect(await store.count()).toBe(2);
    expect(await store.get('old-pinned')).not.toBeNull();
  });

  it('evicts stale low-value items below the value floor', async () => {
    const store = new MemoryLongTermStore();
    const ancient = item({
      id: 'stale',
      confidence: 0.1,
      createdAt: new Date(Date.now() - 400 * 86_400_000).toISOString(),
    });
    const strong = item({ id: 'strong', confidence: 0.9 });
    await store.upsert(ancient);
    await store.upsert(strong);
    const report = await new ForgettingSweep(store, { valueFloor: 0.12 }).sweep();
    expect(report.valueEvicted).toContain('stale');
    expect(await store.count()).toBe(1);
  });

  it('shadows near-duplicate items dominated by a stronger survivor', async () => {
    const store = new MemoryLongTermStore();
    const strong = item({ id: 'strong', content: 'always retry HTTP 429 with exponential backoff', confidence: 0.9 });
    const weakCopy = item({ id: 'weak-copy', content: 'always retry HTTP 429 with exponential backoff', confidence: 0.2 });
    await store.upsert(strong);
    await store.upsert(weakCopy);
    const report = await new ForgettingSweep(store).sweep();
    expect(report.shadowed).toContain('weak-copy');
    expect(await store.count()).toBe(1);
  });

  it('demotes instead of deleting when configured', async () => {
    const store = new MemoryLongTermStore();
    const ancient = item({
      id: 'stale',
      confidence: 0.5,
      createdAt: new Date(Date.now() - 400 * 86_400_000).toISOString(),
    });
    await store.upsert(ancient);
    const report = await new ForgettingSweep(store, {
      valueFloor: 0.5,
      demoteInsteadOfDelete: true,
      demoteConfidence: 0.1,
    }).sweep();
    expect(report.demoted).toEqual(['stale']);
    expect(report.valueEvicted).toEqual([]);
    const after = await store.get('stale');
    expect(after!.confidence).toBe(0.1);
  });

  it('honors maxEvictionsPerRun', async () => {
    const store = new MemoryLongTermStore();
    for (let i = 0; i < 5; i++) {
      await store.upsert(item({ id: `t${i}`, createdAt: '2020-01-01T00:00:00.000Z', updatedAt: '2020-01-01T00:00:00.000Z' }));
    }
    const report = await new ForgettingSweep(store, {
      ttlBefore: '2025-01-01T00:00:00.000Z',
      maxEvictionsPerRun: 2,
    }).sweep();
    expect(report.ttlEvicted).toHaveLength(2);
    expect(await store.count()).toBe(3);
  });

  it('forgettingSummary renders the counts', async () => {
    const store = new MemoryLongTermStore();
    await store.upsert(item({ id: 'old', createdAt: '2020-01-01T00:00:00.000Z', updatedAt: '2020-01-01T00:00:00.000Z' }));
    const report = await new ForgettingSweep(store, { ttlBefore: '2025-01-01T00:00:00.000Z' }).sweep();
    const summary = forgettingSummary(report);
    expect(summary).toContain('removed 1');
    expect(summary).toContain('ttl=1');
  });
});
