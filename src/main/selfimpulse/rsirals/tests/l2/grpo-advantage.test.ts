/**
 * Hand-computed mathematical verification of GRPO advantage estimation
 * (arXiv:2402.03300): mean-centering, std normalization with ε, leave-one-out,
 * length normalization, token broadcast, multi-turn variants.
 */
import { describe, expect, it } from 'vitest';
import { AdvantageEstimator, meanOf, stdOf, broadcastTokenAdvantage, defaultAdvantageConfig } from '../../src/l2/advantage/grpo.js';
import type { RolloutGroup, RolloutTrajectory } from '../../src/l2/types.js';

function fakeTrajectory(id: string, tokens: number): RolloutTrajectory {
  return {
    trajectoryId: id,
    requestId: 'r',
    taskId: 't',
    candidateIndex: 0,
    status: 'completed',
    turns: [{ role: 'assistant', content: 'x'.repeat(tokens * 4), tokenCount: tokens }],
    finalAnswer: 'x',
    skillsUsed: [],
    promptTokens: 0,
    completionTokens: tokens,
    totalTokens: tokens,
    wallClockMs: 1,
    finishedAt: 0,
  };
}

function group(ids: readonly string[], tokens: readonly number[]): RolloutGroup {
  return {
    taskId: 't',
    requestId: 'r',
    candidates: ids.map((id, i) => fakeTrajectory(id, tokens[i])),
  };
}

describe('stats primitives', () => {
  it('mean of [1,0,1,0] is 0.5', () => {
    expect(meanOf([1, 0, 1, 0])).toBeCloseTo(0.5);
  });
  it('unbiased std of [1,0,1,0] is sqrt(1/3)', () => {
    expect(stdOf([1, 0, 1, 0])).toBeCloseTo(Math.sqrt(1 / 3), 10);
  });
  it('std of a single element is 0', () => {
    expect(stdOf([2])).toBe(0);
  });
});

describe('GRPO plain (mean-centered) advantage', () => {
  const est = new AdvantageEstimator({ variant: 'grpo', stdEpsilon: 1e-6, discountGamma: 0.99, lengthNormExponent: 0, klCoefficient: 0, klEpsilon: 1e-6 });
  const ids = ['a', 'b', 'c', 'd'];
  const rewards = new Map([
    ['a', 1], ['b', 0], ['c', 1], ['d', 0],
  ]);
  const ga = est.estimate({ group: group(ids, [10, 10, 10, 10]), rewards });

  it('sums to zero within the group', () => {
    const sum = ga.entries.reduce((acc, e) => acc + e.advantage, 0);
    expect(sum).toBeCloseTo(0, 10);
  });
  it('advantages are ±0.5 for rewards [1,0,1,0]', () => {
    expect(ga.entries[0].advantage).toBeCloseTo(0.5, 10);
    expect(ga.entries[1].advantage).toBeCloseTo(-0.5, 10);
  });
  it('group mean/std recorded correctly', () => {
    expect(ga.meanReward).toBeCloseTo(0.5);
    expect(ga.stdReward).toBeCloseTo(Math.sqrt(1 / 3), 10);
  });
});

describe('GRPO std-normalized advantage', () => {
  const est = new AdvantageEstimator({ ...defaultAdvantageConfig(), variant: 'grpo-std-norm' });
  const rewards = new Map([['a', 1], ['b', 0], ['c', 1], ['d', 0]]);
  const ga = est.estimate({ group: group(['a', 'b', 'c', 'd'], [10, 10, 10, 10]), rewards });
  const expected = 0.5 / (Math.sqrt(1 / 3) + 1e-6);
  it('A = (r − mean)/(std + ε)', () => {
    expect(ga.entries[0].advantage).toBeCloseTo(expected, 8);
    expect(ga.entries[1].advantage).toBeCloseTo(-expected, 8);
  });
  it('epsilon guards zero-variance groups', () => {
    const est2 = new AdvantageEstimator({ ...defaultAdvantageConfig(), variant: 'grpo-std-norm' });
    const same = new Map([['a', 1], ['b', 1], ['c', 1], ['d', 1]]);
    const ga2 = est2.estimate({ group: group(['a', 'b', 'c', 'd'], [10, 10, 10, 10]), rewards: same });
    for (const e of ga2.entries) expect(e.advantage).toBeCloseTo(0, 6);
  });
});

describe('leave-one-out baseline', () => {
  const est = new AdvantageEstimator({ ...defaultAdvantageConfig(), variant: 'leave-one-out' });
  const rewards = new Map([['a', 1], ['b', 0], ['c', 1], ['d', 0]]);
  const ga = est.estimate({ group: group(['a', 'b', 'c', 'd'], [10, 10, 10, 10]), rewards });
  it('A_i = r_i − mean(r_{−i}) → ±2/3 for [1,0,1,0] (hand-computed)', () => {
    // r_a=1: mean(others)=mean([0,1,0])=1/3 → A=2/3; r_b=0: mean([1,1,0])=2/3 → A=−2/3.
    expect(ga.entries[0].advantage).toBeCloseTo(2 / 3, 10);
    expect(ga.entries[1].advantage).toBeCloseTo(-2 / 3, 10);
  });
  it('pairwise LOO gives ±1 for [1,0]', () => {
    const est2 = new AdvantageEstimator({ ...defaultAdvantageConfig(), variant: 'leave-one-out' });
    const ga2 = est2.estimate({ group: group(['a', 'b'], [4, 4]), rewards: new Map([['a', 1], ['b', 0]]) });
    expect(ga2.entries[0].advantage).toBeCloseTo(1, 10);
    expect(ga2.entries[1].advantage).toBeCloseTo(-1, 10);
  });
  it('still sums to zero', () => {
    const sum = ga.entries.reduce((acc, e) => acc + e.advantage, 0);
    expect(sum).toBeCloseTo(0, 10);
  });
});

describe('length-normalized advantage', () => {
  const est = new AdvantageEstimator({ ...defaultAdvantageConfig(), variant: 'length-normalized', lengthNormExponent: 1 });
  const rewards = new Map([['long', 1], ['short', 0]]);
  const ga = est.estimate({ group: group(['long', 'short'], [100, 10]), rewards });
  it('divides advantage by token count^exponent (hand-computed)', () => {
    // mean=0.5 → A_long=+0.5/100=0.005, A_short=−0.5/10=−0.05.
    expect(ga.entries[0].advantage).toBeCloseTo(0.5, 10);
    expect(ga.entries[0].lengthNormalized).toBeCloseTo(0.005, 10);
    expect(ga.entries[1].lengthNormalized).toBeCloseTo(-0.05, 10);
  });
  it('magnitude shrinks with token count at equal |A|', () => {
    const est2 = new AdvantageEstimator({ ...defaultAdvantageConfig(), variant: 'length-normalized', lengthNormExponent: 1 });
    // Rewards symmetric around mean → |A|=0.5 each; length scales the magnitude.
    const same = new Map([['long', 1.5], ['short', 0.5]]);
    const ga2 = est2.estimate({ group: group(['long', 'short'], [100, 10]), rewards: same });
    expect(Math.abs(ga2.entries[1].lengthNormalized)).toBeGreaterThan(Math.abs(ga2.entries[0].lengthNormalized));
    expect(ga2.entries[0].lengthNormalized).toBeCloseTo(0.005, 10);
    expect(ga2.entries[1].lengthNormalized).toBeCloseTo(-0.05, 10);
  });
});

describe('token-level credit broadcast', () => {
  it('stamps the sequence advantage on every token', () => {
    const traj = fakeTrajectory('a', 8);
    const toks = broadcastTokenAdvantage(traj, 0.42, []);
    expect(toks).toHaveLength(8);
    for (const t of toks) expect(t).toBeCloseTo(0.42, 12);
  });
  it('subtracts per-token KL penalties', () => {
    const traj = fakeTrajectory('a', 4);
    const toks = broadcastTokenAdvantage(traj, 1.0, [0.1, 0.2, 0.3, 0.4]);
    expect(toks[0]).toBeCloseTo(0.9, 12);
    expect(toks[3]).toBeCloseTo(0.6, 12);
  });

  it('estimator applies the KL penalty once per token (no double subtraction)', () => {
    const est = new AdvantageEstimator({ ...defaultAdvantageConfig(), klCoefficient: 1 });
    const traj: RolloutTrajectory = {
      ...fakeTrajectory('a', 2),
      turns: [{ role: 'assistant', content: 'xx', tokenCount: 2, tokenLogprobs: [0, 0] }],
    };
    const ga = est.estimate({
      group: { taskId: 't', requestId: 'r', candidates: [traj] },
      rewards: new Map([['a', 1]]),
      referenceLogprobs: new Map([['a', [-0.2, -0.4]]]),
    });
    const entry = ga.entries[0];
    expect(entry.klPenalties[0]).toBeGreaterThan(0);
    expect(entry.klPenalties[1]).toBeGreaterThan(entry.klPenalties[0]);
    // single candidate → sequence advantage 0; each token gets exactly −KL_t,
    // never −mean(KL) − KL_t (the double-subtraction regression).
    expect(entry.tokenAdvantages[0]).toBeCloseTo(-entry.klPenalties[0]!, 12);
    expect(entry.tokenAdvantages[1]).toBeCloseTo(-entry.klPenalties[1]!, 12);
  });
});

describe('multi-turn GRPO variants', () => {
  function multiTurnTrajectory(id: string): RolloutTrajectory {
    return {
      ...fakeTrajectory(id, 10),
      turns: [
        { role: 'assistant', content: 'plan', tokenCount: 4 },
        { role: 'assistant', content: 'call', toolCalls: [{ id: '1', name: 'run', argumentsJson: '{}' }], tokenCount: 4 },
        { role: 'tool', content: 'result', tokenCount: 2 },
        { role: 'assistant', content: 'final', tokenCount: 4 },
      ],
    };
  }
  const mkGroup = (ids: readonly string[]): RolloutGroup => ({
    taskId: 't',
    requestId: 'r',
    candidates: ids.map(multiTurnTrajectory),
  });

  it('discounted variant: later turns receive full credit, earlier decayed', () => {
    const est = new AdvantageEstimator({ ...defaultAdvantageConfig(), variant: 'multi-turn-discounted', discountGamma: 0.5 });
    const ga = est.estimate({ group: mkGroup(['a', 'b']), rewards: new Map([['a', 1], ['b', 0]]) });
    const turns = ga.entries[0].turnAdvantages as number[];
    expect(turns).toHaveLength(3);
    expect(turns[2]).toBeCloseTo(0.5, 10);
    expect(turns[1]).toBeCloseTo(0.25, 10);
    expect(turns[0]).toBeCloseTo(0.125, 10);
  });

  it('trailing variant: turns after last tool interaction carry credit, earlier zero', () => {
    const est = new AdvantageEstimator({ ...defaultAdvantageConfig(), variant: 'multi-turn-trailing' });
    const ga = est.estimate({ group: mkGroup(['a', 'b']), rewards: new Map([['a', 1], ['b', 0]]) });
    const turns = ga.entries[0].turnAdvantages as number[];
    expect(turns[0]).toBe(0);
    expect(turns[1]).toBe(0);
    expect(turns[2]).toBeCloseTo(0.5, 10);
  });
});

describe('estimateAll + error paths', () => {
  it('throws when no rewards are provided for a group', () => {
    const est = new AdvantageEstimator();
    expect(() => est.estimate({ group: group(['a', 'b'], [5, 5]), rewards: new Map() })).toThrow(/no rewards/);
  });
});
