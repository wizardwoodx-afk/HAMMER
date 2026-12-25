/**
 * Tests for lesson verification and cross-task transfer: evidence-based
 * confidence updates, contradiction detection, scope decisions.
 */
import { describe, it, expect } from 'vitest';
import { LessonVerifier, preWriteLessonCheck } from '../../src/l1/reflection/verification.js';
import { LessonTransferAnalyzer } from '../../src/l1/reflection/transfer.js';
import type { LongTermMemoryStore, ReplayStore } from '../../src/l1/memory/store.js';
import type { MemoryItem } from '../../src/l1/schemas/memory.js';
import type { ExperienceEntry } from '../../src/l1/schemas/memory.js';
import type { EpisodeRecord } from '../../src/l1/schemas/episode.js';
import { makeEpisode } from './fakes.js';

let memCounter = 0;
function makeMemory(overrides: Partial<MemoryItem> = {}): MemoryItem {
  memCounter++;
  return {
    id: `mem_${memCounter}`,
    kind: 'lesson',
    content: 'always validate tool arguments before calling',
    confidence: 0.5,
    recallCount: 0,
    mergeCount: 1,
    sourceEpisodes: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    pinned: false,
    embedding: [],
    ...overrides,
  };
}

/** Minimal long-term memory store fake. */
function fakeMemoryStore(items: MemoryItem[]): LongTermMemoryStore & { items: MemoryItem[] } {
  const store: LongTermMemoryStore & { items: MemoryItem[] } = {
    kind: 'memory',
    items,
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
      return true;
    },
    async count() {
      return items.length;
    },
  };
  return store;
}

/** Minimal replay store fake with controllable attached lessons. */
function fakeReplayStore(entries: ExperienceEntry[]): ReplayStore {
  return {
    kind: 'memory',
    async push(entry) {
      entries.push(entry);
    },
    async list() {
      return [...entries];
    },
    async update(entry) {
      const i = entries.findIndex((e) => e.id === entry.id);
      if (i !== -1) entries[i] = entry;
    },
    async delete(id) {
      const i = entries.findIndex((e) => e.id === id);
      if (i === -1) return false;
      entries.splice(i, 1);
      return true;
    },
    async count() {
      return entries.length;
    },
  };
}

describe('LessonVerifier', () => {
  it('promotes lessons corroborated by subsequent successes', async () => {
    const lessonText = 'always validate tool arguments before calling';
    const lesson = makeMemory({ content: lessonText, sourceEpisodes: ['ep_origin'] });
    const memStore = fakeMemoryStore([lesson]);
    const episodes: EpisodeRecord[] = [
      makeEpisode({ taskType: 'codegen', outcome: 'success', taskInput: lessonText, reward: 1 }),
      makeEpisode({ taskType: 'codegen', outcome: 'success', taskInput: `${lessonText} carefully`, reward: 1 }),
      makeEpisode({ taskType: 'codegen', outcome: 'success', taskInput: `remember: ${lessonText}`, reward: 1 }),
    ];
    const verifier = new LessonVerifier(memStore, fakeReplayStore([]));
    const results = await verifier.verify(episodes);
    expect(results).toHaveLength(1);
    expect(results[0].verdict).toBe('supported');
    expect(results[0].corroboratingEpisodes.length).toBeGreaterThanOrEqual(2);
    expect(results[0].adjustedConfidence).toBeGreaterThan(0.5);
    expect(results[0].promote).toBe(true);
    expect(memStore.items[0].pinned).toBe(true);
  });

  it('flags lessons contradicted by failures where they were applied', async () => {
    const lessonText = 'always retry the deploy step twice';
    const lesson = makeMemory({ content: lessonText, confidence: 0.6 });
    const episodes: EpisodeRecord[] = [
      makeEpisode({ taskType: 'deploy', outcome: 'failure', taskInput: lessonText, reward: 0 }),
      makeEpisode({ taskType: 'deploy', outcome: 'failure', taskInput: `follow rule: ${lessonText}`, reward: 0 }),
    ];
    // Both failures had the lesson attached in the replay buffer.
    const replay = fakeReplayStore(
      episodes.map((e, i) => ({
        id: `exp_${i}`,
        episodeId: e.id,
        taskType: 'deploy',
        priority: 1,
        surprise: 1,
        reward: 0,
        outcome: 'failure' as const,
        transcriptHead: '',
        lessons: [lessonText],
        sampleCount: 0,
        createdAt: new Date().toISOString(),
        epoch: 0,
      })),
    );
    const verifier = new LessonVerifier(fakeMemoryStore([lesson]), replay);
    const results = await verifier.verify(episodes);
    expect(results[0].verdict).toBe('contradicted');
    expect(results[0].drop).toBe(true);
  });

  it('marks lessons with no relevant follow-up as unverifiable and keeps confidence', async () => {
    const lesson = makeMemory({ content: 'use the staging environment for smoke tests' });
    const memStore = fakeMemoryStore([lesson]);
    const episodes = [makeEpisode({ taskType: 'image-gen', outcome: 'success' })];
    const verifier = new LessonVerifier(memStore, fakeReplayStore([]));
    const results = await verifier.verify(episodes);
    expect(results[0].verdict).toBe('unverifiable');
    expect(results[0].adjustedConfidence).toBeCloseTo(lesson.confidence, 5);
    expect(memStore.items).toHaveLength(1);
  });

  it('preWriteLessonCheck rejects near-duplicates of existing lessons', () => {
    const existing = [makeMemory({ content: 'always validate tool arguments before invoking any tool call' })];
    const check = preWriteLessonCheck(
      ['always validate tool arguments before invoking any tool call!', 'install helm charts with pinned versions'],
      existing,
      0.6,
    );
    expect(check.accepted).toEqual(['install helm charts with pinned versions']);
    expect(check.duplicatesOf).toEqual([existing[0].id]);
  });
});

describe('LessonTransferAnalyzer', () => {
  it('promotes type-agnostic lessons that help in multiple foreign types', () => {
    const lesson = makeMemory({
      content: 'check free disk space before starting long-running builds',
      taskType: 'build',
    });
    const episodes = [
      makeEpisode({ taskType: 'ci', outcome: 'success', taskInput: 'check free disk space before starting long-running builds', reward: 1 }),
      makeEpisode({ taskType: 'deploy', outcome: 'success', taskInput: 'check free disk space before starting long-running builds', reward: 1 }),
    ];
    const decisions = new LessonTransferAnalyzer().analyze([lesson], episodes);
    expect(decisions).toHaveLength(1);
    expect(decisions[0].decision).toBe('promote-global');
    expect(decisions[0].targetTaskType).toBeUndefined();
    expect(decisions[0].foreignSuccesses.sort()).toEqual(['ci', 'deploy']);
  });

  it('re-scopes lessons that fail in foreign types', () => {
    const lesson = makeMemory({ content: 'use python3.9 compatible syntax', taskType: 'codegen' });
    const episodes = [
      makeEpisode({ taskType: 'data', outcome: 'failure', taskInput: 'use python3.9 compatible syntax', reward: 0 }),
      makeEpisode({ taskType: 'analysis', outcome: 'failure', taskInput: 'use python3.9 compatible syntax', reward: 0 }),
    ];
    const decisions = new LessonTransferAnalyzer().analyze([lesson], episodes);
    expect(decisions[0].decision).toBe('re-scope');
    expect(decisions[0].targetTaskType).toBe('codegen');
  });

  it('abstains without foreign evidence', () => {
    const lesson = makeMemory({ content: 'prefetch remote artifacts in the morning batch', taskType: 'build' });
    const decisions = new LessonTransferAnalyzer().analyze([lesson], [
      makeEpisode({ taskType: 'build', outcome: 'success' }),
    ]);
    expect(decisions[0].decision).toBe('abstain');
  });

  it('filterForTaskType drops lessons scoped to other task types', () => {
    const lessons = [
      makeMemory({ content: 'global lesson one', taskType: undefined }),
      makeMemory({ content: 'codegen-only lesson', taskType: 'codegen' }),
      makeMemory({ content: 'deploy-only lesson', taskType: 'deploy' }),
    ];
    const forCodegen = LessonTransferAnalyzer.filterForTaskType(lessons, 'codegen');
    expect(forCodegen.map((l) => l.content)).toEqual(['global lesson one', 'codegen-only lesson']);
    const forUnknown = LessonTransferAnalyzer.filterForTaskType(lessons, undefined);
    expect(forUnknown.map((l) => l.content)).toEqual(['global lesson one']);
  });
});
