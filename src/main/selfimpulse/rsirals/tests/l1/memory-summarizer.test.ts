/**
 * Tests for the memory summarizer: clustering, extractive fallback summaries,
 * store write-back semantics and budget fitting.
 */
import { describe, it, expect } from 'vitest';
import { MemorySummarizer, extractiveSummary } from '../../src/l1/memory/summarizer.js';
import type { MemoryItem } from '../../src/l1/schemas/memory.js';
import type { LongTermMemoryStore } from '../../src/l1/memory/store.js';
import { FakeModelClient } from './fakes.js';

let counter = 0;
function makeMemory(content: string, overrides: Partial<MemoryItem> = {}): MemoryItem {
  counter++;
  return {
    id: `m_${counter}`,
    kind: 'fact',
    content,
    confidence: 0.5,
    recallCount: 0,
    mergeCount: 1,
    sourceEpisodes: [`ep_${counter}`],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    pinned: false,
    embedding: [],
    ...overrides,
  };
}

function fakeStore(items: MemoryItem[]): LongTermMemoryStore & { items: MemoryItem[]; deleted: string[] } {
  return {
    kind: 'memory',
    items,
    deleted: [],
    async upsert(item) {
      const i = items.findIndex((m) => m.id === item.id);
      if (i === -1) items.push(item);
      else items[i] = item;
    },
    async get(id) {
      return items.find((m) => m.id === id) ?? null;
    },
    async list(query) {
      let out = [...items];
      if (query.kinds) out = out.filter((m) => query.kinds!.includes(m.kind));
      if (query.taskType) out = out.filter((m) => m.taskType === query.taskType);
      if (query.limit) out = out.slice(0, query.limit);
      return out;
    },
    async delete(id) {
      const i = items.findIndex((m) => m.id === id);
      if (i === -1) return false;
      items.splice(i, 1);
      this.deleted.push(id);
      return true;
    },
    async count() {
      return items.length;
    },
  };
}

describe('MemorySummarizer clustering', () => {
  it('groups same-kind, same-scope, overlapping items', () => {
    const s = new MemorySummarizer(null);
    const items = [
      makeMemory('the deploy pipeline uses canary stages before rollout'),
      makeMemory('deploy pipeline canary stages gate the production rollout'),
      makeMemory('deploy pipeline canary stages stop at the smoke tests'),
      makeMemory('unrelated note about painting the bike shed green'),
    ];
    const clusters = s.cluster(items, 0.3);
    expect(clusters.length).toBe(2);
    const big = clusters.sort((a, b) => b.length - a.length)[0];
    expect(big.length).toBe(3);
    expect(big.every((m) => m.kind === 'fact')).toBe(true);
  });

  it('never mixes kinds or task scopes', () => {
    const s = new MemorySummarizer(null);
    const items = [
      makeMemory('shared content alpha beta', { kind: 'fact' }),
      makeMemory('shared content alpha beta', { kind: 'lesson' }),
      makeMemory('shared content alpha beta', { taskType: 'deploy' }),
      makeMemory('shared content alpha beta', { taskType: 'codegen' }),
    ];
    const clusters = s.cluster(items);
    expect(clusters.length).toBe(4);
  });
});

describe('extractive summaries', () => {
  it('deduplicates sentences and respects the token budget', () => {
    const cluster = [
      makeMemory('The retry policy waits 30 seconds between attempts. It gives up after five tries.'),
      makeMemory('The retry policy waits 30 seconds between attempts. Failures log a structured event.'),
      makeMemory('Alerting fires after the final retry attempt fails.'),
    ];
    const summary = extractiveSummary(cluster, 60);
    expect(summary.toLowerCase()).toContain('30 seconds');
    const occurrences = (summary.match(/30 seconds/g) ?? []).length;
    expect(occurrences).toBe(1);
  });

  it('falls back to the highest-confidence content for degenerate clusters', () => {
    const summary = extractiveSummary([makeMemory('single short line')], 50);
    expect(summary).toContain('single short line');
  });
});

describe('MemorySummarizer.summarizeStore', () => {
  it('abstractive path uses the model output when wired', async () => {
    const model = new FakeModelClient(
      [{ contains: 'Items:', text: 'Merged summary: the deploy pipeline uses canary stages.' }],
      'fallback',
    );
    const items = [
      makeMemory('deploy pipeline canary stage one'),
      makeMemory('deploy pipeline canary stage two'),
      makeMemory('deploy pipeline canary stage three'),
    ];
    const s = new MemorySummarizer(model, { minClusterSize: 3 });
    const out = await s.summarizeStore(fakeStore(items), false);
    expect(out).toHaveLength(1);
    expect(out[0].summary).toContain('canary stages');
    expect(out[0].sourceIds).toHaveLength(3);
    expect(out[0].confidence).toBeGreaterThan(0.5);
    expect(model.callCount).toBe(1);
  });

  it('write-back replaces folded members with a summary item', async () => {
    const items = [
      makeMemory('lesson: pin dependency versions in CI builds always'),
      makeMemory('lesson: pin dependency versions in CI builds for hermetic runs'),
      makeMemory('lesson: pin dependency versions in CI builds before publishing'),
    ];
    const store = fakeStore(items);
    const s = new MemorySummarizer(null, { minClusterSize: 3 });
    const out = await s.summarizeStore(store, true);
    expect(out).toHaveLength(1);
    expect(store.deleted).toHaveLength(3);
    expect(await store.count()).toBe(1);
    const summaryItem = store.items[0];
    expect(summaryItem.id.startsWith('summ_')).toBe(true);
    expect(summaryItem.mergeCount).toBe(3);
    expect(summaryItem.sourceEpisodes).toHaveLength(3);
  });

  it('leaves small clusters untouched', async () => {
    const items = [makeMemory('a lone fact nothing overlaps with')];
    const store = fakeStore(items);
    const s = new MemorySummarizer(null, { minClusterSize: 3 });
    const out = await s.summarizeStore(store, true);
    expect(out).toHaveLength(0);
    expect(store.deleted).toHaveLength(0);
  });
});
