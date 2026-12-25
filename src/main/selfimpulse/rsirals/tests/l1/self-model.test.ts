/**
 * Tests for the capability self-model: EMA competence updates, failure
 * streaks, the Skill∞ reflection gate and regression detection in snapshots.
 */
import { describe, it, expect } from 'vitest';
import { CapabilitySelfModel, selfModelFromEpisodes } from '../../src/l1/reflection/self-model.js';
import { makeEpisode } from './fakes.js';

describe('CapabilitySelfModel', () => {
  it('updates EMA competence per task type', () => {
    const model = new CapabilitySelfModel({ alpha: 0.5 });
    model.observe({ taskType: 'deploy', outcome: 'success', reward: 1 });
    model.observe({ taskType: 'deploy', outcome: 'success', reward: 1 });
    const c = model.competenceFor('deploy')!;
    expect(c.episodesSeen).toBe(2);
    expect(c.emaSuccess).toBeGreaterThan(0.8);
    expect(c.currentFailureStreak).toBe(0);
    model.observe({ taskType: 'deploy', outcome: 'failure', reward: 0 });
    expect(model.competenceFor('deploy')!.emaSuccess).toBeLessThan(c.emaSuccess);
    expect(model.competenceFor('deploy')!.currentFailureStreak).toBe(1);
  });

  it('tracks failure streaks across outcomes', () => {
    const model = new CapabilitySelfModel({ alpha: 0.5 });
    for (let i = 0; i < 4; i++) model.observe({ taskType: 'hard', outcome: 'failure' });
    expect(model.competenceFor('hard')!.currentFailureStreak).toBe(4);
    model.observe({ taskType: 'hard', outcome: 'success' });
    expect(model.competenceFor('hard')!.currentFailureStreak).toBe(0);
  });

  it('blends reward into the competence signal', () => {
    const model = new CapabilitySelfModel({ alpha: 1, rewardWeight: 0.5 });
    model.observe({ taskType: 't', outcome: 'partial', reward: 1 });
    // (0.5*0.5 outcome) + (0.5*1 reward) = 0.75 with alpha=1
    expect(model.competenceFor('t')!.emaSuccess).toBeCloseTo(0.75, 5);
  });

  it('struggling() surfaces low-EMA types with long streaks', () => {
    const model = new CapabilitySelfModel();
    for (let i = 0; i < 5; i++) model.observe({ taskType: 'broken', outcome: 'failure' });
    model.observe({ taskType: 'fine', outcome: 'success', reward: 1 });
    const struggling = model.struggling();
    expect(struggling.map((c) => c.taskType)).toEqual(['broken']);
  });

  it('gates meta-reflection by improvement band', () => {
    const model = new CapabilitySelfModel({ minEpisodes: 2 });
    expect(model.shouldReflectFor('unknown-type').eligible).toBe(false);
    for (let i = 0; i < 3; i++) model.observe({ taskType: 'saturated', outcome: 'success', reward: 1 });
    expect(model.shouldReflectFor('saturated').eligible).toBe(false);
    expect(model.shouldReflectFor('saturated').reason).toContain('saturated');
    for (let i = 0; i < 6; i++) model.observe({ taskType: 'hopeless', outcome: 'failure' });
    expect(model.shouldReflectFor('hopeless').eligible).toBe(false);
    for (let i = 0; i < 3; i++) model.observe({ taskType: 'learning', outcome: i === 2 ? 'failure' : 'success' });
    const gate = model.shouldReflectFor('learning');
    expect(gate.eligible).toBe(true);
  });

  it('detects regressions between snapshots', () => {
    const model = new CapabilitySelfModel({ minEpisodes: 2, regressionThreshold: 0.15 });
    for (let i = 0; i < 4; i++) model.observe({ taskType: 'web', outcome: 'success', reward: 1 });
    const first = model.snapshot();
    expect(first.regressing).toEqual([]);
    for (let i = 0; i < 4; i++) model.observe({ taskType: 'web', outcome: 'failure', reward: 0 });
    const second = model.snapshot(first);
    expect(second.regressing).toContain('web');
    expect(second.overallSuccess).toBeLessThan(first.overallSuccess);
    expect(second.underobserved).toEqual([]);
  });

  it('backfills from episode history and forgets types', () => {
    const episodes = [
      ...Array.from({ length: 5 }, () => makeEpisode({ taskType: 'git-ops', outcome: 'success', reward: 1 })),
      ...Array.from({ length: 5 }, () => makeEpisode({ taskType: 'db-migrate', outcome: 'failure', reward: 0 })),
    ];
    const { model, snapshot } = selfModelFromEpisodes(episodes);
    expect(snapshot.competencies).toHaveLength(2);
    expect(model.competenceFor('git-ops')!.emaSuccess).toBeGreaterThan(
      model.competenceFor('db-migrate')!.emaSuccess,
    );
    expect(model.forget('git-ops')).toBe(true);
    expect(model.competenceFor('git-ops')).toBeNull();
    model.reset();
    expect(model.all()).toHaveLength(0);
  });
});
