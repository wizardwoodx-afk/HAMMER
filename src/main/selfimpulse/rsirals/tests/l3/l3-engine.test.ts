// Spec: L3Engine orchestration — team runs, workflow install, curation,
// distillation, SKILL-KD, budget hard stops.

import { describe, expect, it } from 'vitest';
import { L3Engine } from '../../src/l3/l3-engine.js';
import { buildChainTopology } from '../../src/l3/teams/topology.js';
import { FakeModelClient, makeBus, makeTask, makeTrajectory, makeStep, makeOutcome, FakeSkillLibrary, FakeRolloutEngine } from './helpers.js';
import { BudgetExceededError } from '../../src/l3/errors.js';
import type { SearchConfig } from '../../src/l3/types.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SEARCH_CONFIG: SearchConfig = {
  generations: 2, populationSize: 3, eliteK: 1, tournamentSize: 2,
  mutationRate: 0.7, crossoverRate: 0.3, baselineEfficiency: 0.35,
  targetEfficiencyRatio: [1.2, 1.6],
};

function makeEngine(model: FakeModelClient, totalTokens = 100_000) {
  return new L3Engine(model, makeBus(), {
    budget: { totalTokens, warningRatio: 0.8 },
    messageBudget: { maxMessages: 32, maxRounds: 2, maxTokens: 4000 },
    baselineTokensPerTask: 1000,
    search: SEARCH_CONFIG,
  });
}

describe('L3Engine', () => {
  it('runs a team task and converts the rollout to a core-style trajectory', async () => {
    const engine = makeEngine(new FakeModelClient());
    const t = await engine.runTeamTask({ taskId: 't1', taskDescription: 'do the thing' });
    expect(t.taskId).toBe('t1');
    expect(t.steps.length).toBeGreaterThan(0);
    expect(t.outcome.success).toBeDefined();
    expect(engine.budgetSnapshot().used).toBe(t.tokensSpent);
    expect(engine.usageBySource()['team:t1']).toBe(t.tokensSpent);
    expect(await engine.episodeCount()).toBe(1);
  });

  it('runs workflow search and installs the champion topology', async () => {
    const engine = makeEngine(new FakeModelClient(), 500_000);
    const tasks = [makeTask({ id: 's1', description: 'searchable task one' })];
    const result = await engine.searchWorkflows(tasks);
    expect(result.champion).toBeTruthy();
    expect(engine.currentTopology).toBeTruthy();
    expect(engine.budgetSnapshot().used).toBeGreaterThan(0);
  });

  it('curates trajectories through the engine', async () => {
    const engine = makeEngine(new FakeModelClient());
    const winners = [makeTrajectory({ taskId: 't1' })];
    const losers = [makeTrajectory({ taskId: 't1', outcome: makeOutcome({ success: false, score: 0.1, qualityScore: 0.1 }) })];
    const tasks = [makeTask({ id: 't1' })];
    const result = await engine.curateTrajectories([...winners, ...losers], tasks);
    expect(result.stats.passedFilters).toBe(1);
    expect(result.pairs.length).toBeGreaterThan(0);
  });

  it('runs a distillation job end-to-end', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'l3eng-'));
    const engine = makeEngine(new FakeModelClient(), 1_000_000);
    const tasks = [makeTask({ id: 'task_1', description: 'x' })];
    let call = 0;
    const rollouts = new FakeRolloutEngine((ts) => {
      const q = call === 0 ? 0.5 : 0.9;
      call++;
      return ts.map((t, i) => makeTrajectory({
        id: `e${call}_${i}`, taskId: t.id,
        steps: [makeStep(0, { thought: 'good generalizable reasoning' }), makeStep(1, { action: 'verify-result' })],
        outcome: makeOutcome({ success: q > 0.5, score: q, qualityScore: q, verifierPass: q > 0.5 }),
      }));
    });
    const state = await engine.runDistillation(tasks, rollouts, undefined, 2, dir);
    expect(state.status).toBe('completed');
    expect(state.iterations).toBe(2);
    rmSync(dir, { recursive: true, force: true });
  });

  it('distills skills into the library through the port', async () => {
    const engine = makeEngine(new FakeModelClient());
    const library = new FakeSkillLibrary();
    const winners = [makeTrajectory({ taskId: 't1', steps: [makeStep(0, { thought: 'always validate inputs before transforming data' }), makeStep(1, { action: 'validate-schema' })] })];
    const result = await engine.distillSkills(winners, library);
    expect(result.written.length).toBeGreaterThan(0);
    expect(await library.list()).toHaveLength(result.written.length);
  });

  it('swaps in an explicit topology', async () => {
    const engine = makeEngine(new FakeModelClient());
    const topology = buildChainTopology();
    engine.setTeamTopology(topology);
    const t = await engine.runTeamTask({ taskId: 't1', taskDescription: 'plan then execute' });
    expect(t.metadata?.workflowId).toBe('chain');
  });

  it('enforces the hard token stop across engine operations', async () => {
    const engine = makeEngine(new FakeModelClient(), 5); // tinier than any rollout
    await expect(engine.runTeamTask({ taskId: 't1', taskDescription: 'x' })).rejects.toThrow(BudgetExceededError);
    // Overspend is rejected atomically: nothing was booked.
    expect(engine.budgetSnapshot().used).toBeLessThanOrEqual(5);
  });

  it('hard-stops when cumulative spend reaches the cap', async () => {
    const engine = makeEngine(new FakeModelClient(), 400);
    let threw = false;
    for (let i = 0; i < 100 && !threw; i++) {
      try {
        await engine.runTeamTask({ taskId: `t${i}`, taskDescription: 'y' });
      } catch (err) {
        threw = err instanceof BudgetExceededError;
      }
    }
    expect(threw).toBe(true);
    expect(engine.budgetSnapshot().used).toBeLessThanOrEqual(400);
  });
});
