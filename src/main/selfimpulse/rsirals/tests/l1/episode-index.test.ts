/**
 * Tests for the EpisodeIndex: cached queries, semantic search with the
 * embeddings hook, fallback scoring, and analytics.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { MemoryEpisodeStore } from '../../src/l1/episodes/store.js';
import { EpisodeIndex } from '../../src/l1/episodes/search.js';
import { makeEpisode } from './fakes.js';
import { FakeEmbeddingProvider } from './fakes.js';

describe('EpisodeIndex', () => {
  let store: MemoryEpisodeStore;
  let index: EpisodeIndex;

  beforeEach(async () => {
    store = new MemoryEpisodeStore();
    index = new EpisodeIndex(store);
    for (let i = 0; i < 5; i++) {
      const ep = makeEpisode({
        taskType: i % 2 === 0 ? 'code-gen' : 'web-scrape',
        outcome: i < 3 ? 'success' : 'failure',
        reward: i < 3 ? 0.8 + i * 0.05 : 0,
      });
      await store.append(ep);
      index.index(ep);
    }
  });

  it('serves structured queries from cache', () => {
    const code = index.query({ taskType: 'code-gen' });
    expect(code).toHaveLength(3);
    expect(code.every((e) => e.taskType === 'code-gen')).toBe(true);
    const failures = index.query({ outcome: 'failure' });
    expect(failures).toHaveLength(2);
    const limited = index.query({ sortBy: 'reward', limit: 2 });
    expect(limited[0].reward!).toBeGreaterThanOrEqual(limited[1].reward!);
  });

  it('tracks recent ids, failures and task histograms', () => {
    expect(index.recentIds(3)).toHaveLength(3);
    expect(index.recentFailures(5)).toHaveLength(2);
    const hist = index.taskTypeHistogram();
    expect(hist).toEqual([
      { taskType: 'code-gen', count: 3 },
      { taskType: 'web-scrape', count: 2 },
    ]);
    expect(index.byTaskType('web-scrape', 10)).toHaveLength(2);
  });

  it('produces analytics with sliding-window success rate', () => {
    const a = index.analytics();
    expect(a.total).toBe(5);
    expect(a.byOutcome.success).toBe(3);
    expect(a.meanReward).toBeGreaterThan(0);
    expect(a.recentSuccessRate(2)).toBe(0); // two newest are failures
    expect(a.recentSuccessRate(5)).toBeCloseTo(0.6);
  });

  it('semantic search degrades to token-overlap without embeddings', async () => {
    const results = await index.search({ text: 'implement feature', limit: 3 });
    expect(results.length).toBeGreaterThan(0);
  });

  it('semantic search uses embeddings when wired', async () => {
    const idx = new EpisodeIndex(store, new FakeEmbeddingProvider());
    await idx.rebuild();
    const results = await idx.search({ text: 'implement feature', limit: 3, semanticWeight: 1 });
    expect(results.length).toBeGreaterThan(0);
    expect(idx.size).toBe(5);
  });

  it('remove() drops records from the index', () => {
    const first = index.query({ limit: 1 })[0];
    index.remove(first.id);
    expect(index.size).toBe(4);
  });

  it('rebuild() syncs from the store', async () => {
    const idx2 = new EpisodeIndex(store);
    const n = await idx2.rebuild();
    expect(n).toBe(5);
    expect(idx2.query({ outcome: 'success' })).toHaveLength(3);
  });
});
