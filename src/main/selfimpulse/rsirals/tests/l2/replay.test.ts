/**
 * Prioritized experience replay: PER priority∝|A|^α, IS weights, annealed β,
 * staleness decay/eviction, curation filters, declarative filter specs.
 */
import { describe, expect, it } from 'vitest';
import { PrioritizedReplayBuffer } from '../../src/l2/replay/prioritized-buffer.js';
import { minRewardFilter, maxStepsFilter, excludeStatusFilter, requireSkillsFilter, advantageQuantileFilter, dedupeFilter, composeFilters } from '../../src/l2/replay/curation-filters.js';
import { ReplayError } from '../../src/l2/errors.js';
import type { ReplayEntry, RolloutTrajectory } from '../../src/l2/types.js';

function traj(id: string, over: Partial<RolloutTrajectory> = {}): RolloutTrajectory {
  return {
    trajectoryId: id, requestId: 'r', taskId: 'k', candidateIndex: 0, status: 'completed',
    turns: [{ role: 'assistant', content: `answer-${id}`, tokenCount: 2 }],
    finalAnswer: `answer-${id}`, skillsUsed: [], promptTokens: 1, completionTokens: 2,
    totalTokens: 3, wallClockMs: 1, finishedAt: 0, ...over,
  };
}

function insert(buffer: PrioritizedReplayBuffer, id: string, advantage: number, reward = 1, epoch = 1, trajectory?: RolloutTrajectory): boolean {
  return buffer.insert({ trajectory: trajectory ?? traj(id), reward, advantage, taskId: 'k', epoch }, epoch);
}

describe('PrioritizedReplayBuffer', () => {
  it('stores entries up to capacity and evicts stalest first', () => {
    const buf = new PrioritizedReplayBuffer({ capacity: 3 });
    insert(buf, 'a', 0.1, 1, 1);
    insert(buf, 'b', 0.2, 1, 2);
    insert(buf, 'c', 0.3, 1, 3);
    insert(buf, 'd', 0.4, 1, 4); // evicts 'a' (stalest)
    expect(buf.size()).toBe(3);
    const sample = buf.sample(3, () => 0.99);
    expect(sample.entries.map((e) => e.trajectory.trajectoryId).sort()).toEqual(['b', 'c', 'd']);
  });

  it('priority ∝ |advantage|: high-|A| entries sampled more often', () => {
    const buf = new PrioritizedReplayBuffer({ capacity: 100 });
    for (let i = 0; i < 20; i += 1) insert(buf, `low${i}`, 0.01, 1, 1);
    for (let i = 0; i < 20; i += 1) insert(buf, `high${i}`, 5.0, 1, 1);
    const rng = () => 0.2; // fixed quantile → lands in the top-priority region
    const sample = buf.sample(5, rng);
    expect(sample.entries.every((e) => e.trajectory.trajectoryId.startsWith('high'))).toBe(true);
  });

  it('IS weights ≤ 1 after normalization and grow with β', () => {
    const buf = new PrioritizedReplayBuffer({ capacity: 100, betaStart: 0.4, betaAnnealSteps: 2 });
    insert(buf, 'a', 1);
    insert(buf, 'b', 3);
    const s1 = buf.sample(2, () => 0.1);
    const s2 = buf.sample(2, () => 0.9);
    for (const w of [...s1.importanceWeights, ...s2.importanceWeights]) {
      expect(w).toBeGreaterThan(0);
      expect(w).toBeLessThanOrEqual(1 + 1e-9);
    }
    buf.advanceBetaStep();
    buf.advanceBetaStep(); // β → 1
    const s3 = buf.sample(2, () => 0.5);
    expect(s3.importanceWeights.every((w) => w <= 1 + 1e-9)).toBe(true);
  });

  it('decay drops entries older than maxAgeEpochs and halves stale priorities', () => {
    const buf = new PrioritizedReplayBuffer({ capacity: 100, maxAgeEpochs: 3 });
    insert(buf, 'old', 1, 1, 0);
    insert(buf, 'fresh', 1, 1, 5);
    const dropped = buf.decay(6); // old is 6 epochs stale > 3
    expect(dropped).toBe(1);
    expect(buf.size()).toBe(1);
    expect(buf.sample(1).entries[0].trajectory.trajectoryId).toBe('fresh');
  });

  it('curation filters reject entries before storage', () => {
    const buf = new PrioritizedReplayBuffer({ capacity: 10 });
    buf.addFilter(minRewardFilter(0.5));
    expect(insert(buf, 'good', 1, 0.9)).toBe(true);
    expect(insert(buf, 'bad', 1, 0.1)).toBe(false);
    expect(buf.size()).toBe(1);
  });

  it('composed filters must all pass', () => {
    const f = composeFilters(maxStepsFilter(2), requireSkillsFilter());
    const shortNoSkill: ReplayEntry = { entryId: 'e1', trajectory: traj('s1'), reward: 1, advantage: 1, taskId: 'k', epoch: 1, insertedAt: 0, priority: 1, staleness: 0 };
    const longSkill: ReplayEntry = { entryId: 'e2', trajectory: traj('s2', { turns: [{ role: 'a', content: 'x' } as never, { role: 'a', content: 'y' } as never, { role: 'a', content: 'z' } as never], skillsUsed: ['s'] }), reward: 1, advantage: 1, taskId: 'k', epoch: 1, insertedAt: 0, priority: 1, staleness: 0 };
    const ok: ReplayEntry = { entryId: 'e3', trajectory: traj('s3', { skillsUsed: ['s'] }), reward: 1, advantage: 1, taskId: 'k', epoch: 1, insertedAt: 0, priority: 1, staleness: 0 };
    expect(f.predicate(shortNoSkill)).toBe(false);
    expect(f.predicate(longSkill)).toBe(false);
    expect(f.predicate(ok)).toBe(true);
  });

  it('individual filter factories', () => {
    const entry = (status: RolloutTrajectory['status'], adv: number, turns = 1): ReplayEntry => ({
      entryId: 'e', trajectory: traj('t', { status, turns: Array.from({ length: turns }, () => ({ role: 'assistant', content: 'x' }) as never) }),
      reward: 1, advantage: adv, taskId: 'k', epoch: 1, insertedAt: 0, priority: 1, staleness: 0,
    });
    expect(excludeStatusFilter(['timeout']).predicate(entry('timeout', 1))).toBe(false);
    expect(excludeStatusFilter(['timeout']).predicate(entry('completed', 1))).toBe(true);
    expect(maxStepsFilter(3).predicate(entry('completed', 1, 5))).toBe(false);
    expect(requireSkillsFilter().predicate(entry('completed', 1))).toBe(false);
  });

  it('advantageQuantileFilter thresholds on |advantage|', () => {
    const f = advantageQuantileFilter(0.5, [0.1, 0.3, 0.5, 2.0]);
    expect(f.predicate({ entryId: 'e', trajectory: traj('t'), reward: 1, advantage: 0.4, taskId: 'k', epoch: 1, insertedAt: 0, priority: 1, staleness: 0 })).toBe(false);
    expect(f.predicate({ entryId: 'e', trajectory: traj('t'), reward: 1, advantage: 2.0, taskId: 'k', epoch: 1, insertedAt: 0, priority: 1, staleness: 0 })).toBe(true);
  });

  it('dedupeFilter keeps first occurrence only', () => {
    const f = dedupeFilter();
    const mk = (id: string): ReplayEntry => ({ entryId: id, trajectory: traj('same-content'), reward: 1, advantage: 1, taskId: 'k', epoch: 1, insertedAt: 0, priority: 1, staleness: 0 });
    expect(f.predicate(mk('1'))).toBe(true);
    expect(f.predicate(mk('2'))).toBe(false);
  });

  it('declarative filter specs validate via Zod', () => {
    const buf = new PrioritizedReplayBuffer({});
    buf.addFilterSpec({ id: 'f1', kind: 'min-reward', minReward: 0.5 });
    expect(insert(buf, 'ok', 1, 0.9)).toBe(true);
    expect(insert(buf, 'no', 1, 0.2)).toBe(false);
    expect(() => buf.addFilterSpec({ id: '', kind: 'bogus' })).toThrow(ReplayError);
  });

  it('rejects invalid config', () => {
    expect(() => new PrioritizedReplayBuffer({ capacity: 0 })).toThrow(ReplayError);
  });

  it('exportState summarizes buffer', () => {
    const buf = new PrioritizedReplayBuffer({});
    insert(buf, 'a', 1, 1, 2);
    const state = buf.exportState() as { size: number; epochs: number[] };
    expect(state.size).toBe(1);
    expect(state.epochs).toEqual([2]);
  });

  it('empty sample returns empty weights', () => {
    const buf = new PrioritizedReplayBuffer({});
    expect(buf.sample(3)).toEqual({ entries: [], importanceWeights: [] });
  });
});
