/**
 * SAGE (arXiv:2512.17102) Eq.1 truth-table verification:
 *   R² = r² + 𝟏[r¹=1]·𝟏[r²=1]·b_skill(q²|q¹)
 * Bonus only when the chain precedent succeeded AND q² succeeded AND the skill
 * was actually reused. Also verifies give-up penalty and step penalties.
 */
import { describe, expect, it } from 'vitest';
import { RewardShaper, combineBaseReward, trajectoryReusedChainSkill } from '../../src/l2/rewards/reward-shaper.js';
import { VerifierRegistry } from '../../src/l2/rewards/verifier-registry.js';
import type { ChainRewardInput, RolloutGroup, RolloutTrajectory, VerifierConfigInput } from '../../src/l2/types.js';

// Task fixtures kept as metadata for chain provenance (used by readers/tests).
export const taskA = { id: 'q1', prompt: 'solve a', domain: 'coding', difficulty: 0.5, verifierId: 'v-success', metadata: {} };
export const taskB = { id: 'q2', prompt: 'solve b', domain: 'coding', difficulty: 0.5, verifierId: 'v-success', metadata: {} };

function traj(id: string, opts: { skillsUsed?: string[]; giveUp?: boolean; taskId: string }): RolloutTrajectory {
  const finalAnswer = opts.giveUp ? 'I cannot solve this task.' : 'const answer = 42;';
  return {
    trajectoryId: id,
    requestId: 'r',
    taskId: opts.taskId,
    candidateIndex: 0,
    status: 'completed',
    turns: [
      { role: 'user', content: 'go', tokenCount: 2 },
      { role: 'assistant', content: finalAnswer, tokenCount: 5 },
    ],
    finalAnswer,
    skillsUsed: opts.skillsUsed ?? [],
    promptTokens: 4,
    completionTokens: 5,
    totalTokens: 9,
    wallClockMs: 1,
    finishedAt: 0,
  };
}

/** Deterministic stub verifier: passes when the trajectory's answer looks like code. */
const codeVerifier: VerifierConfigInput = {
  id: 'v-success',
  kind: 'task-success',
  options: { numericTolerance: 1e-6, mustInclude: [], mustNotInclude: [] },
  weight: 1,
  gating: true,
  enabled: true,
};

/** Stub verifier that fails everything except trajectories with `skillsUsed`. */
const failAll: VerifierConfigInput = {
  id: 'v-fail',
  kind: 'task-success',
  options: { numericTolerance: 1e-6, mustInclude: [], mustNotInclude: [] },
  weight: 1,
  gating: true,
  enabled: true,
};

function mkRegistry(mode: 'code-pass' | 'all-fail', passByTask?: ReadonlyMap<string, boolean>): VerifierRegistry {
  const registry = new VerifierRegistry();
  if (mode === 'code-pass') {
    registry.registerFactory('task-success', (config) => ({
      config,
      verify: async (t: never) => {
        const traj = t as unknown as RolloutTrajectory;
        const passed = /const |function /.test(traj.finalAnswer);
        return { verifierId: config.id, kind: 'task-success' as const, passed, score: passed ? 1 : 0, reason: passed ? 'code ok' : 'no code', durationMs: 0 };
      },
    }));
    registry.register(codeVerifier);
  } else {
    // Selective failure: per-task pass map lets truth-table rows force r¹/r²
    // independently (e.g. r¹=0 with r²=1).
    const passMap = passByTask ?? new Map();
    registry.registerFactory('task-success', (config) => ({
      config,
      verify: async (t: never) => {
        const traj = t as unknown as RolloutTrajectory;
        const passed = passMap.get(traj.taskId) ?? false;
        return { verifierId: config.id, kind: 'task-success' as const, passed, score: passed ? 1 : 0, reason: passed ? 'code ok' : 'no code', durationMs: 0 };
      },
    }));
    registry.register({ ...failAll, id: 'v-success' });
  }
  return registry;
}

function group(taskId: string, candidates: RolloutTrajectory[]): RolloutGroup {
  return { taskId, requestId: 'r', candidates };
}

async function shapeChain(
  registry: VerifierRegistry,
  first: RolloutTrajectory[],
  second: RolloutTrajectory[],
): Promise<Map<string, number>> {
  const shaper = new RewardShaper(registry, { skillBonusMagnitude: 1.0, giveUpPenalty: -1.0, stepPenalty: 0, freeSteps: 8, formatWeight: 0, minReward: -2, maxReward: 3 });
  const chain: ChainRewardInput = {
    chainId: 'c1',
    firstGroup: group('q1', first),
    secondGroup: group('q2', second),
  };
  const shaped = await shaper.shapeChain(chain);
  return new Map(shaped.map((s) => [s.trajectory.trajectoryId, s.breakdown.totalReward]));
}

describe('SAGE Eq.1 truth table (b_skill = 1.0)', () => {
  // rows: [r1 passes, r2 passes, reused] → expected R²
  const cases: [boolean, boolean, boolean, number][] = [
    [true, true, true, 2.0],   // r²=1 + bonus 1
    [true, true, false, 1.0],  // no reuse → no bonus
    [true, false, true, 0.0],  // r²=0 → no bonus
    [false, true, true, 1.0],  // r¹=0 → no bonus
    [false, false, false, 0.0],
  ];
  for (const [r1, r2, reused, expected] of cases) {
    it(`r1=${r1 ? 1 : 0}, r2=${r2 ? 1 : 0}, reuse=${reused} → R²=${expected}`, async () => {
      // Selective registry: force r¹=r1 and r²=r2 independently per row.
      const passMap = new Map<string, boolean>([['q1', r1], ['q2', r2]]);
      const r = r1 && r2 ? mkRegistry('code-pass') : mkRegistry('all-fail', passMap);
      const first = [traj('t1', { taskId: 'q1' })];
      const second = [traj('t2', { taskId: 'q2', skillsUsed: reused ? ['s1'] : [] })];
      const shaped = await shapeChain(r, first, second);
      const total = shaped.get('t2') as number;
      // Shaped total = baseReward + bonus + format(0) + penalties(step=0).
      expect(total).toBeCloseTo(expected, 6);
    });
  }

  it('r¹ success with reuse in a succeeding q² grants exactly b_skill extra', async () => {
    const registry = mkRegistry('code-pass');
    const first = [traj('t1', { taskId: 'q1' })];
    const second = [traj('t2', { taskId: 'q2', skillsUsed: ['s1'] })];
    const shaped = await shapeChain(registry, first, second);
    expect(shaped.get('t2')).toBeCloseTo(2.0, 6);
  });

  it('failure of the chain precedent blocks the bonus even with reuse', async () => {
    const registry = mkRegistry('code-pass');
    const first = [traj('t1', { taskId: 'q1', giveUp: true })];
    const second = [traj('t2', { taskId: 'q2', skillsUsed: ['s1'] })];
    const shaped = await shapeChain(registry, first, second);
    expect(shaped.get('t2')).toBeCloseTo(1.0, 6);
  });

  it('q¹ trajectories are shaped with plain R¹ = r¹ (no bonus term)', async () => {
    const registry = mkRegistry('code-pass');
    const first = [traj('t1', { taskId: 'q1' })];
    const second = [traj('t2', { taskId: 'q2' })];
    const shaper = new RewardShaper(registry, {});
    const s1 = await shaper.shapeGroup(group('q1', first));
    void second; // q² group unused in the plain R¹ assertion
    expect(s1[0].breakdown.skillBonus).toBe(0);
    expect(s1[0].breakdown.baseReward).toBeCloseTo(1, 6);
  });
});

describe('give-up penalty (iron rule #3)', () => {
  it('trajectory that gives up without code receives −1.0', async () => {
    const registry = mkRegistry('all-fail');
    const shaper = new RewardShaper(registry, { giveUpPenalty: -1.0 });
    const shaped = await shaper.shapeGroup(group('q1', [traj('g1', { taskId: 'q1', giveUp: true })]));
    expect(shaped[0].breakdown.giveUpPenalty).toBeCloseTo(-1.0, 6);
  });
  it('trajectory with code never gets the give-up penalty', async () => {
    const registry = mkRegistry('all-fail');
    const shaper = new RewardShaper(registry, { giveUpPenalty: -1.0 });
    const shaped = await shaper.shapeGroup(group('q1', [traj('g2', { taskId: 'q1' })]));
    expect(shaped[0].breakdown.giveUpPenalty).toBe(0);
  });
});

describe('helpers', () => {
  it('combineBaseReward is 0 when a gating give-up outcome fails', () => {
    const r = combineBaseReward([
      { verifierId: 'v', kind: 'task-success', passed: true, score: 1, reason: '', durationMs: 0 },
      { verifierId: 'v', kind: 'task-success', passed: false, score: 0, reason: '', durationMs: 0, details: { giveUp: true } },
    ]);
    expect(r).toBe(0);
  });
  it('combineBaseReward averages weighted scores otherwise', () => {
    const r = combineBaseReward([
      { verifierId: 'a', kind: 'task-success', passed: true, score: 1, reason: '', durationMs: 0 },
      { verifierId: 'b', kind: 'trajectory-format', passed: true, score: 0.5, reason: '', durationMs: 0 },
    ]);
    expect(r).toBeCloseTo((1 + 0.5 * 0.5) / 1.5, 10);
  });
  it('trajectoryReusedChainSkill: true with skillsUsed, textual fallback', () => {
    expect(trajectoryReusedChainSkill(traj('x', { taskId: 'q', skillsUsed: ['s'] }))).toBe(true);
    const textual = traj('y', { taskId: 'q' });
    const textualTraj: RolloutTrajectory = {
      ...textual,
      turns: [{ role: 'assistant', content: 'I will reuse the skill according to the precedent.', tokenCount: 8 }],
    };
    expect(trajectoryReusedChainSkill(textualTraj)).toBe(true);
  });
});
