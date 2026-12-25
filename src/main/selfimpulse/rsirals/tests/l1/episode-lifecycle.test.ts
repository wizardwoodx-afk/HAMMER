/**
 * Tests for episode lifecycle: compaction policy selection, summarization
 * (model + heuristic fallback), write-back, and archive sweeping.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { MemoryEpisodeStore } from '../../src/l1/episodes/store.js';
import {
  EpisodeCompactor,
  EpisodeArchiveSweeper,
  retainCriticalSteps,
  renderTranscript,
  heuristicSummary,
} from '../../src/l1/episodes/lifecycle.js';
import { makeEpisode, FakeModelClient } from './fakes.js';

describe('EpisodeCompactor', () => {
  let store: MemoryEpisodeStore;
  beforeEach(() => {
    store = new MemoryEpisodeStore();
  });

  it('heuristic compaction summarizes without a model', async () => {
    const ep = makeEpisode({ tools: [{ name: 'shell', error: 'exit 1' }] });
    await store.append(ep);
    const compactor = new EpisodeCompactor(store, null);
    const results = await compactor.run(undefined, 10);
    expect(results).toHaveLength(1);
    const updated = await store.get(ep.id);
    expect(updated.lifecycle).toBe('summarized');
    expect(updated.summary).toContain('TASK:');
    expect(updated.steps.length).toBeLessThan(ep.steps.length);
    expect(results[0].modelUsed).toBe(false);
  });

  it('preserves exemplar-tagged and high-reward episodes', async () => {
    const exemplar = makeEpisode({ reward: 1 });
    exemplar.tags = ['exemplar'];
    const highReward = makeEpisode({ reward: 0.95 });
    const normal = makeEpisode({ reward: 0.5 });
    for (const e of [exemplar, highReward, normal]) await store.append(e);
    const compactor = new EpisodeCompactor(store, null);
    const eligible = await compactor.select();
    expect(eligible.map((e) => e.id)).toEqual([normal.id]);
  });

  it('model-based summaries are used when the model returns text', async () => {
    const ep = makeEpisode({});
    await store.append(ep);
    const model = new FakeModelClient([{ contains: 'EPISODE', text: 'TASK: x\nAPPROACH: y' }]);
    const compactor = new EpisodeCompactor(store, model as never);
    const [result] = await compactor.run(undefined, 10);
    expect(result.modelUsed).toBe(true);
    expect(result.summary).toContain('TASK:');
    const updated = await store.get(ep.id);
    expect(updated.summary).toBe('TASK: x\nAPPROACH: y');
  });

  it('falls back to heuristic summary when the model errors', async () => {
    const ep = makeEpisode({});
    await store.append(ep);
    const model = new FakeModelClient();
    model.failNext = 5;
    const compactor = new EpisodeCompactor(store, model as never);
    const [result] = await compactor.run(undefined, 10);
    expect(result.summary).toContain('TASK:');
    expect(result.modelUsed).toBe(true); // model wired even though it failed
  });

  it('retainCriticalSteps keeps answer, errors, and head', () => {
    const ep = makeEpisode({
      tools: [{ name: 'a' }, { name: 'b', error: 'boom' }, { name: 'c' }],
    });
    const kept = retainCriticalSteps(ep);
    const kinds = kept.map((s) => `${s.index}:${s.kind}`);
    // head (first 4 steps incl. thought, tool a, obs a, tool b) + answer + error steps
    expect(kinds.some((k) => k.endsWith('answer'))).toBe(true);
    expect(kept.some((s) => s.verdict === 'error')).toBe(true);
    expect(kept.length).toBeLessThan(ep.steps.length);
  });

  it('renderTranscript bounds output and marks errors', () => {
    const ep = makeEpisode({ tools: [{ name: 'shell', error: 'boom' }] });
    const text = renderTranscript(ep, 2000);
    expect(text).toContain('THOUGHT');
    expect(text).toContain('[ERROR]');
    expect(text.length).toBeLessThanOrEqual(2000);
  });

  it('heuristicSummary lists tools and errors', () => {
    const ep = makeEpisode({ tools: [{ name: 'shell', error: 'exit 1' }, { name: 'read' }] });
    const s = heuristicSummary(ep);
    expect(s).toContain('shellx1');
    expect(s).toContain('exit 1');
    expect(s).toContain('OUTCOME: failure');
  });
});

describe('EpisodeArchiveSweeper', () => {
  it('removes archived episodes older than the cutoff', async () => {
    const store = new MemoryEpisodeStore();
    const old = makeEpisode({});
    old.lifecycle = 'archived';
    old.endedAt = '2020-01-01T00:00:00.000Z';
    const fresh = makeEpisode({});
    fresh.lifecycle = 'archived';
    fresh.endedAt = new Date().toISOString();
    await store.append(old);
    await store.append(fresh);
    const sweeper = new EpisodeArchiveSweeper(store);
    const removed = await sweeper.sweep('2025-01-01T00:00:00.000Z');
    expect(removed).toEqual([old.id]);
    expect(await store.count()).toBe(1);
  });
});
