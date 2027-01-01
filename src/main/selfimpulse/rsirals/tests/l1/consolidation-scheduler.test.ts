/**
 * Tests for the consolidation scheduler: duplicate estimation, trigger
 * decisions, cooldowns and state persistence.
 */
import { describe, it, expect } from 'vitest';
import { ConsolidationScheduler } from '../../src/l1/memory/consolidation-scheduler.js';
import type { MemoryItem } from '../../src/l1/schemas/memory.js';
import type { LongTermMemoryStore } from '../../src/l1/memory/store.js';

let n = 0;
function item(content: string): MemoryItem {
  n++;
  return {
    id: `cm_${n}`,
    kind: 'fact',
    content,
    confidence: 0.5,
    recallCount: 0,
    mergeCount: 1,
    sourceEpisodes: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    pinned: false,
    embedding: [],
  };
}

function store(items: MemoryItem[]): LongTermMemoryStore {
  return {
    kind: 'memory',
    async upsert(mem) {
      const i = items.findIndex((m) => m.id === mem.id);
      if (i === -1) items.push(mem);
      else items[i] = mem;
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
}

describe('ConsolidationScheduler', () => {
  it('estimates duplicate fractions from near-duplicate clusters', async () => {
    const s = new ConsolidationScheduler();
    const dupStore = store([
      item('retry failed jobs with exponential backoff in the queue worker'),
      item('retry failed jobs with exponential backoff in the queue workers'),
      item('retry failed jobs with exponential backoff inside queue worker code'),
      item('water the office plants every friday afternoon'),
    ]);
    const frac = await s.estimateDuplicateFraction(dupStore);
    expect(frac).toBeGreaterThan(0.5); // 3 of 4 items are near-duplicates
    const cleanStore = store([
      item('alpha procedure for database migrations'),
      item('bravo procedure for cache invalidation policies'),
      item('charlie procedure for log rotation schedules'),
    ]);
    expect(await s.estimateDuplicateFraction(cleanStore)).toBe(0);
  });

  it('triggers on high duplicate fraction', async () => {
    const s = new ConsolidationScheduler({ duplicateTrigger: 0.3 });
    const dupStore = store([
      item('the deploy pipeline stages build then test then release'),
      item('the deploy pipeline stages build then test then release now'),
      item('unrelated one-off entry about kayaking trips'),
      item('unrelated one-off entry about kayaking trips too'),
    ]);
    const decision = await s.shouldRunConsolidation(dupStore);
    expect(decision.shouldRun).toBe(true);
    expect(decision.reason).toContain('duplicate');
    expect(decision.inCooldown).toBe(false);
  });

  it('triggers on store growth since the last pass', async () => {
    const s = new ConsolidationScheduler({ growthTrigger: 3, cooldownMs: 0 });
    const items = [item('a one'), item('b two')];
    const st = store(items);
    s.markRan(2, 0);
    items.push(item('c three'), item('d four'), item('e five'), item('f six'), item('g seven'), item('h eight'));
    const decision = await s.shouldRunConsolidation(st);
    expect(decision.shouldRun).toBe(true);
    expect(decision.reason).toContain('grew by');
    expect(decision.growthSinceLastPass).toBe(6);
  });

  it('respects the cooldown window', async () => {
    const s = new ConsolidationScheduler({ cooldownMs: 60_000, growthTrigger: 5 });
    const st = store([item('x'), item('y')]);
    s.markRan(2, 0);
    for (let i = 0; i < 10; i++) await st.upsert(item(`fresh entry number ${i} with unique wording ${i * 13}`));
    const decision = await s.shouldRunConsolidation(st);
    expect(decision.shouldRun).toBe(false);
    expect(decision.inCooldown).toBe(true);
    // Simulate an old pass to escape the cooldown.
    s.setState({ ...s.getState(), lastPassAt: new Date(Date.now() - 120_000).toISOString() });
    const after = await s.shouldRunConsolidation(st);
    expect(after.inCooldown).toBe(false);
    expect(after.shouldRun).toBe(true);
  });

  it('runs an initial pass on first sight of a non-trivial store', async () => {
    const s = new ConsolidationScheduler({ growthTrigger: 5 });
    const st = store([item('a'), item('b'), item('c'), item('d'), item('e'), item('f')]);
    const decision = await s.shouldRunConsolidation(st);
    expect(decision.shouldRun).toBe(true);
    expect(decision.reason).toContain('initial pass');
  });

  it('tracks state across markRan and persists via setState', () => {
    const s = new ConsolidationScheduler();
    s.markRan(20, 5);
    s.markRan(18, 2);
    const state = s.getState();
    expect(state.passesRun).toBe(2);
    expect(state.itemsRemoved).toBe(7);
    expect(state.lastCountAtPass).toBe(18);
    expect(state.lastPassAt).not.toBeNull();
    const restored = new ConsolidationScheduler();
    restored.setState(state);
    expect(restored.getState()).toEqual(state);
  });

  it('abstains below both triggers', async () => {
    const s = new ConsolidationScheduler({ growthTrigger: 100, duplicateTrigger: 0.9, cooldownMs: 0 });
    const st = store([item('one unique'), item('two unique'), item('three unique')]);
    s.markRan(0, 0);
    const decision = await s.shouldRunConsolidation(st);
    expect(decision.shouldRun).toBe(false);
    expect(decision.reason).toContain('no trigger');
  });
});
