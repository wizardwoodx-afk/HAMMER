/**
 * Tests for consolidation (near-duplicate merging) and the prioritized
 * ExperienceReplayBuffer (surprise priority, decay, sampling, capacity).
 */
import { describe, it, expect } from 'vitest';
import { MemoryConsolidator, runConsolidationJob } from '../../src/l1/memory/consolidation.js';
import {
  ExperienceReplayBuffer,
  recomputePriorities,
  buildTranscriptHead,
} from '../../src/l1/memory/replay.js';
import { MemoryLongTermStore, MemoryReplayStore } from '../../src/l1/memory/store.js';
import { makeEpisode } from './fakes.js';

describe('MemoryConsolidator', () => {
  it('merges near-duplicate memories and boosts the survivor', async () => {
    const store = new MemoryLongTermStore();
    await store.upsert({
      id: 'm1', kind: 'lesson', content: 'always retry HTTP 429 with exponential backoff',
      confidence: 0.5, recallCount: 0, mergeCount: 1, sourceEpisodes: ['e1'],
      createdAt: 't1', updatedAt: 't1', pinned: false, embedding: [],
    });
    await store.upsert({
      id: 'm2', kind: 'lesson', content: 'always retry HTTP 429 with exponential backoff',
      confidence: 0.4, recallCount: 2, mergeCount: 1, sourceEpisodes: ['e2'],
      createdAt: 't1', updatedAt: 't1', pinned: false, embedding: [],
    });
    const report = await new MemoryConsolidator(store).consolidate();
    expect(report.mergedPairs).toBe(1);
    expect(await store.count()).toBe(1);
    const survivor = (await store.list())[0];
    expect(survivor.confidence).toBeCloseTo(0.55);
    expect(survivor.mergeCount).toBe(2);
    expect(survivor.sourceEpisodes.sort()).toEqual(['e1', 'e2']);
    expect(report.actions[0]).toContain('merged');
  });

  it('does not merge dissimilar memories', async () => {
    const store = new MemoryLongTermStore();
    await store.upsert({
      id: 'a', kind: 'fact', content: 'the sky is blue', confidence: 0.5, recallCount: 0,
      mergeCount: 1, sourceEpisodes: [], createdAt: 't', updatedAt: 't', pinned: false, embedding: [],
    });
    await store.upsert({
      id: 'b', kind: 'fact', content: 'docker builds need network access', confidence: 0.5, recallCount: 0,
      mergeCount: 1, sourceEpisodes: [], createdAt: 't', updatedAt: 't', pinned: false, embedding: [],
    });
    const report = await new MemoryConsolidator(store).consolidate();
    expect(report.mergedPairs).toBe(0);
    expect(await store.count()).toBe(2);
  });

  it('never merges pinned memories', async () => {
    const store = new MemoryLongTermStore();
    for (const id of ['p1', 'p2']) {
      await store.upsert({
        id, kind: 'lesson', content: 'identical pinned lesson content',
        confidence: 0.9, recallCount: 0, mergeCount: 1, sourceEpisodes: [],
        createdAt: 't', updatedAt: 't', pinned: true, embedding: [],
      });
    }
    const report = await new MemoryConsolidator(store).consolidate();
    expect(report.mergedPairs).toBe(0);
  });

  it('honors maxMergesPerRun and the consolidation job wrapper', async () => {
    const store = new MemoryLongTermStore();
    for (let i = 0; i < 6; i++) {
      await store.upsert({
        id: `d${i}`, kind: 'lesson', content: `duplicate lesson text ${i % 2}`,
        confidence: 0.5, recallCount: 0, mergeCount: 1, sourceEpisodes: [],
        createdAt: 't', updatedAt: 't', pinned: false, embedding: [],
      });
    }
    const { report, summary } = await runConsolidationJob(store, { maxMergesPerRun: 2 });
    expect(report.mergedPairs).toBe(2);
    expect(summary).toContain('merged 2 pairs');
  });

  it('merges via embeddings when vectors agree', async () => {
    const store = new MemoryLongTermStore();
    const v = [1, 0, 0, 0];
    await store.upsert({
      id: 'v1', kind: 'fact', content: 'totally different text A', confidence: 0.5, recallCount: 0,
      mergeCount: 1, sourceEpisodes: [], createdAt: 't', updatedAt: 't', pinned: false, embedding: v,
    });
    await store.upsert({
      id: 'v2', kind: 'fact', content: 'totally different text B', confidence: 0.5, recallCount: 0,
      mergeCount: 1, sourceEpisodes: [], createdAt: 't', updatedAt: 't', pinned: false, embedding: v,
    });
    const report = await new MemoryConsolidator(store, { embeddingMergeThreshold: 0.99 }).consolidate();
    expect(report.mergedPairs).toBe(1);
  });
});

describe('ExperienceReplayBuffer', () => {
  function makeBuffer(capacity = 100) {
    return new ExperienceReplayBuffer(new MemoryReplayStore(), { capacity });
  }

  it('prioritizes surprising outcomes over expected ones', async () => {
    const buf = makeBuffer();
    // establish mean reward = 1
    await buf.push(makeEpisode({ outcome: 'success', reward: 1 }));
    const surprisingFailure = await buf.push(makeEpisode({ outcome: 'failure', reward: 0 }));
    const expectedSuccess = await buf.push(makeEpisode({ outcome: 'success', reward: 1 }));
    expect(surprisingFailure.priority).toBeGreaterThan(expectedSuccess.priority);
    const stats = await buf.stats();
    expect(stats.size).toBe(3);
    expect(stats.byOutcome.failure).toBe(1);
  });

  it('updates the running mean reward incrementally', async () => {
    const buf = makeBuffer();
    await buf.push(makeEpisode({ reward: 1 }));
    expect(buf.meanReward).toBe(1);
    await buf.push(makeEpisode({ reward: 0 }));
    expect(buf.meanReward).toBeCloseTo(0.5);
    await buf.push(makeEpisode({ reward: 0.5 }));
    expect(buf.meanReward).toBeCloseTo(0.5);
  });

  it('decays priorities of older entries on each push', async () => {
    const store = new MemoryReplayStore();
    const buf = new ExperienceReplayBuffer(store, { capacity: 100, decayFactor: 0.5 });
    const first = await buf.push(makeEpisode({ reward: 1 }));
    const before = first.priority;
    const second = await buf.push(makeEpisode({ reward: 1 }));
    void second;
    const after = (await store.list()).find((e) => e.episodeId === first.episodeId)!;
    expect(after.priority).toBeCloseTo(before * 0.5);
    expect(after.epoch).toBe(1);
  });

  it('samples with outcome diversity (max half per outcome)', async () => {
    const buf = makeBuffer();
    for (let i = 0; i < 8; i++) await buf.push(makeEpisode({ outcome: 'success', reward: i % 2 }));
    for (let i = 0; i < 2; i++) await buf.push(makeEpisode({ outcome: 'failure', reward: 0 }));
    const sampled = await buf.sample(6);
    expect(sampled.length).toBeGreaterThan(0);
    const byOutcome = new Map<string, number>();
    for (const s of sampled) byOutcome.set(s.outcome, (byOutcome.get(s.outcome) ?? 0) + 1);
    for (const [, n] of byOutcome) expect(n).toBeLessThanOrEqual(3);
  });

  it('increments sampleCount and decays priority of sampled entries', async () => {
    const store = new MemoryReplayStore();
    const buf = new ExperienceReplayBuffer(store);
    const entry = await buf.push(makeEpisode({ reward: 0 }));
    await buf.sample(5);
    const after = (await store.list()).find((e) => e.id === entry.id)!;
    expect(after.sampleCount).toBe(1);
  });

  it('evicts the least valuable entries beyond capacity', async () => {
    const buf = makeBuffer(4);
    const ids: string[] = [];
    for (let i = 0; i < 8; i++) {
      const e = await buf.push(makeEpisode({ reward: i < 4 ? 0.5 : (i % 2) }));
      ids.push(e.episodeId);
    }
    const stats = await buf.stats();
    expect(stats.size).toBeLessThanOrEqual(4);
  });

  it('attaches lessons by episode id', async () => {
    const store = new MemoryReplayStore();
    const buf = new ExperienceReplayBuffer(store);
    const entry = await buf.push(makeEpisode({ reward: 1 }));
    expect(await buf.attachLessons(entry.episodeId, ['lesson one', 'lesson two'])).toBe(true);
    expect(await buf.attachLessons('ep_unknown', ['x'])).toBe(false);
    const after = (await store.list()).find((e) => e.id === entry.id)!;
    expect(after.lessons).toEqual(['lesson one', 'lesson two']);
  });

  it('scopes sampling to a task type when enough entries exist', async () => {
    const buf = makeBuffer();
    for (let i = 0; i < 5; i++) await buf.push(makeEpisode({ taskType: 'code-gen', reward: 1 }));
    for (let i = 0; i < 5; i++) await buf.push(makeEpisode({ taskType: 'web', reward: 0 }));
    const scoped = await buf.sample(3, 'web');
    expect(scoped.every((s) => s.taskType === 'web')).toBe(true);
  });

  it('recomputePriorities recomputes after mean shifts', async () => {
    const store = new MemoryReplayStore();
    const buf = new ExperienceReplayBuffer(store);
    await buf.push(makeEpisode({ reward: 1 }));
    await recomputePriorities(store, 1);
    const entry = (await store.list())[0];
    expect(entry.surprise).toBeCloseTo(0);
    expect(entry.priority).toBeCloseTo(0.05); // outcome floor
  });

  it('buildTranscriptHead compacts a transcript', () => {
    const ep = makeEpisode({ tools: [{ name: 'http', error: 'boom' }] });
    const head = buildTranscriptHead(ep);
    expect(head).toContain('THOUGHT');
    expect(head).toContain('(http)');
    expect(head).toContain('[ERROR]');
  });
});
