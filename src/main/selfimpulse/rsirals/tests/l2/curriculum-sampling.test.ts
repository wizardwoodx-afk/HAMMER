/**
 * Curriculum sampling distribution verification (arXiv:2607.13104 band sampling;
 * EMNLP 2026 frontier targeting): distribution sums to 1, mass concentrates on
 * frontier-proximate tasks, EMA outcome updates move bands, rotation works.
 */
import { describe, expect, it } from 'vitest';
import { CurriculumScheduler } from '../../src/l2/curriculum/scheduler.js';
import { BandSampler, FrontierSampler, MixedSampler } from '../../src/l2/curriculum/band-sampler.js';
import type { RolloutTask } from '../../src/l2/types.js';

function task(id: string, difficulty: number): RolloutTask {
  return { id, prompt: `do ${id}`, domain: 'coding', difficulty, verifierId: 'v', metadata: {} };
}

const tasks = [task('easy', 0.9), task('mid', 0.5), task('hard', 0.1)];

describe('FrontierSampler', () => {
  const sampler = new FrontierSampler(0.5, 4);
  it('distribution sums to 1', () => {
    const stats = new Map(tasks.map((t) => [t.id, { taskId: t.id, domain: 'coding', difficulty: t.difficulty, successRate: t.difficulty, attempts: 1, repeats: 0, lastSampledAt: 0 }]));
    const dist = sampler.distribution(tasks, stats);
    const sum = [...dist.values()].reduce((a, p) => a + p, 0);
    expect(sum).toBeCloseTo(1, 10);
  });
  it('concentrates mass on the frontier task (success ≈ target)', () => {
    const stats = new Map([
      ['easy', { taskId: 'easy', domain: 'coding', difficulty: 0.9, successRate: 0.95, attempts: 10, repeats: 0, lastSampledAt: 0 }],
      ['mid', { taskId: 'mid', domain: 'coding', difficulty: 0.5, successRate: 0.5, attempts: 10, repeats: 0, lastSampledAt: 0 }],
      ['hard', { taskId: 'hard', domain: 'coding', difficulty: 0.1, successRate: 0.05, attempts: 10, repeats: 0, lastSampledAt: 0 }],
    ]);
    const dist = sampler.distribution(tasks, stats);
    expect(dist.get('mid')).toBeGreaterThan(dist.get('easy') as number);
    expect(dist.get('mid')).toBeGreaterThan(dist.get('hard') as number);
  });
  it('uniform when every task is equidistant from the target', () => {
    const stats = new Map(tasks.map((t) => [t.id, { taskId: t.id, domain: 'coding', difficulty: t.difficulty, successRate: 0.75, attempts: 1, repeats: 0, lastSampledAt: 0 }]));
    const dist = sampler.distribution(tasks, stats);
    for (const p of dist.values()) expect(p).toBeCloseTo(1 / 3, 10);
  });
});

describe('BandSampler', () => {
  const sampler = new BandSampler();
  it('mid-band (0.3–0.7) tasks get the highest weight', () => {
    const stats = new Map([
      ['easy', { taskId: 'easy', domain: 'c', difficulty: 0.9, successRate: 0.9, attempts: 1, repeats: 0, lastSampledAt: 0 }],
      ['mid', { taskId: 'mid', domain: 'c', difficulty: 0.5, successRate: 0.5, attempts: 1, repeats: 0, lastSampledAt: 0 }],
      ['hard', { taskId: 'hard', domain: 'c', difficulty: 0.1, successRate: 0.1, attempts: 1, repeats: 0, lastSampledAt: 0 }],
    ]);
    const dist = sampler.distribution(tasks, stats);
    expect(dist.get('mid')).toBeGreaterThan(dist.get('easy') as number);
    expect(dist.get('mid')).toBeGreaterThan(dist.get('hard') as number);
    const sum = [...dist.values()].reduce((a, p) => a + p, 0);
    expect(sum).toBeCloseTo(1, 10);
  });
});

describe('CurriculumScheduler', () => {
  it('EMA update moves success rates toward observed outcomes', () => {
    const sched = new CurriculumScheduler({ successEmaAlpha: 0.5 });
    sched.registerTasks(tasks);
    const before = sched.getTaskStats('mid')?.successRate ?? 0;
    sched.recordOutcome('mid', true);
    sched.recordOutcome('mid', true);
    const after = sched.getTaskStats('mid')?.successRate ?? 0;
    expect(after).toBeGreaterThan(before);
    // two successes at α=0.5: s' = 0.5s + 0.5 then 0.5s' + 0.5
    expect(after).toBeCloseTo(0.5 * (0.5 * before + 0.5) + 0.5, 10);
  });
  it('throws on unknown task outcome', () => {
    const sched = new CurriculumScheduler({});
    expect(() => sched.recordOutcome('ghost', true)).toThrow(/unknown task/);
  });
  it('throws on invalid bands', () => {
    expect(() => new CurriculumScheduler({ bands: [{ lower: 0.8, upper: 0.2, weight: 1 }] })).toThrow(/upper < lower/);
  });
  it('next() rotates: repeated picks incur repeat penalties', () => {
    const sched = new CurriculumScheduler({ frontierWeight: 10, explorationWeight: 0 });
    sched.registerTasks(tasks);
    const first = sched.next(tasks);
    expect(first.taskId).toBe('mid'); // closest to frontier 0.5 prior
    for (let i = 0; i < 5; i += 1) sched.next(tasks);
    // After maxRepeats, rotation must shift mass away from 'mid'.
    const repeats = sched.getTaskStats('mid')?.repeats ?? 0;
    expect(repeats).toBeLessThanOrEqual(4);
  });
  it('bandFor resolves half-open intervals with closed last band', () => {
    const sched = new CurriculumScheduler({ bands: [{ lower: 0, upper: 0.5, weight: 1 }, { lower: 0.5, upper: 1, weight: 2 }] });
    expect(sched.bandFor(0.3)?.weight).toBe(1);
    expect(sched.bandFor(0.5)?.weight).toBe(2);
    expect(sched.bandFor(1)?.weight).toBe(2);
    expect(sched.bandFor(-0.1)).toBeUndefined();
  });
  it('checkpoint state round-trips', () => {
    const sched = new CurriculumScheduler({});
    sched.registerTasks(tasks);
    sched.recordOutcome('mid', false);
    const state = sched.exportState();
    const restored = new CurriculumScheduler({});
    restored.importState(state as { stats?: never[] });
    expect(restored.getTaskStats('mid')?.attempts).toBe(1);
  });
});

describe('MixedSampler', () => {
  it('blends distributions linearly and sums to 1', () => {
    const stats = new Map(tasks.map((t) => [t.id, { taskId: t.id, domain: 'c', difficulty: t.difficulty, successRate: t.difficulty, attempts: 1, repeats: 0, lastSampledAt: 0 }]));
    const mixed = new MixedSampler(new BandSampler(), new FrontierSampler(), 0.7);
    const dist = mixed.distribution(tasks, stats);
    const sum = [...dist.values()].reduce((a, p) => a + p, 0);
    expect(sum).toBeCloseTo(1, 10);
  });
  it('draw is deterministic under a fixed rng', () => {
    const stats = new Map(tasks.map((t) => [t.id, { taskId: t.id, domain: 'c', difficulty: t.difficulty, successRate: t.difficulty, attempts: 1, repeats: 0, lastSampledAt: 0 }]));
    const mixed = new MixedSampler(new BandSampler(), new FrontierSampler(), 1.0); // always A
    const rng = () => 0.0;
    expect(mixed.draw(tasks, stats, rng).taskId).toBe('hard');
  });
});
