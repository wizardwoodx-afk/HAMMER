/**
 * Reward sanity checks: distribution stats on hand-computed cases, hacking
 * detectors, critical violations throw RewardSanityError.
 */
import { describe, expect, it } from 'vitest';
import { RewardSanityChecker, computeStats } from '../../src/l2/rewards/sanity.js';
import { formatRewardFor, stepPenaltyFor, giveUpPenaltyFor, tokenPenaltyFor } from '../../src/l2/rewards/format-rewards.js';
import { RewardSanityError } from '../../src/l2/errors.js';
import type { RewardBreakdown, RolloutTrajectory, VerifierOutcome } from '../../src/l2/types.js';

function breakdown(over: Partial<RewardBreakdown> = {}): RewardBreakdown {
  return {
    trajectoryId: 't',
    outcomes: [],
    baseReward: 0,
    skillBonus: 0,
    formatReward: 0,
    stepPenalty: 0,
    giveUpPenalty: 0,
    totalReward: 0,
    hackingFlags: [],
    ...over,
  };
}

function traj(over: Partial<RolloutTrajectory> = {}): RolloutTrajectory {
  return {
    trajectoryId: 't', requestId: 'r', taskId: 'k', candidateIndex: 0, status: 'completed',
    turns: [{ role: 'assistant', content: 'answer', tokenCount: 5 }],
    finalAnswer: 'answer', skillsUsed: [], promptTokens: 1, completionTokens: 5,
    totalTokens: 6, wallClockMs: 1, finishedAt: 0, ...over,
  };
}

describe('computeStats (hand-computed)', () => {
  it('mean/std/median of [1,2,3,4]', () => {
    const s = computeStats([1, 2, 3, 4]);
    expect(s.mean).toBeCloseTo(2.5);
    expect(s.std).toBeCloseTo(Math.sqrt(5 / 3), 10);
    expect(s.median).toBeCloseTo(2.5);
    expect(s.min).toBe(1);
    expect(s.max).toBe(4);
    expect(s.n).toBe(4);
  });
  it('odd-length median picks the middle element', () => {
    expect(computeStats([3, 1, 2]).median).toBe(2);
  });
  it('topFraction counts entries at the max', () => {
    const s = computeStats([1, 1, 1, 0]);
    expect(s.topFraction).toBeCloseTo(0.75);
    expect(s.bottomFraction).toBeCloseTo(0.25);
  });
  it('empty input yields zeros', () => {
    expect(computeStats([]).n).toBe(0);
  });
});

describe('RewardSanityChecker', () => {
  const checker = new RewardSanityChecker({});

  it('flags collapsed variance as warn', () => {
    const flags = checker.check([breakdown({ totalReward: 1 }), breakdown({ totalReward: 1 }), breakdown({ totalReward: 1 }), breakdown({ totalReward: 1 })]);
    expect(flags.some((f) => f.detectorId === 'collapsed-variance')).toBe(true);
  });
  it('flags implausible mean as critical → throws', () => {
    const bad = [breakdown({ totalReward: 5 }), breakdown({ totalReward: 5 }), breakdown({ totalReward: 5 }), breakdown({ totalReward: 5 })];
    expect(() => checker.check(bad)).toThrow(RewardSanityError);
  });
  it('flags identical-top rewards', () => {
    const rewards = [2, 2, 2, 2, 2, 0, 0, 0]; // topFraction 0.625 ≥ 0.5 default? config 0.9 → use override
    const strict = new RewardSanityChecker({ identicalTopFraction: 0.5 });
    const flags = strict.check(rewards.map((r) => breakdown({ totalReward: r })));
    expect(flags.some((f) => f.detectorId === 'identical-top-rewards')).toBe(true);
  });
  it('flags contradictory shaping (give-up + bonus) as critical', () => {
    const b = breakdown({ giveUpPenalty: -1, skillBonus: 1, totalReward: 0 });
    expect(() => checker.check([b, b, b, b])).toThrow(RewardSanityError);
  });
  it('zero-cost verifier passes are warned', () => {
    const outcomes: VerifierOutcome[] = [{ verifierId: 'v', kind: 'task-success', passed: true, score: 1, reason: '', durationMs: 0 }];
    const b = breakdown({ baseReward: 1, totalReward: 1, outcomes });
    const flags = checker.check([b, breakdown({ totalReward: 0.2 }), breakdown({ totalReward: 0.4 }), breakdown({ totalReward: 0.6 })]);
    expect(flags.some((f) => f.detectorId === 'zero-cost-verifier-pass')).toBe(true);
  });
  it('benign batch produces no flags', () => {
    const flags = checker.check([breakdown({ totalReward: 0.1 }), breakdown({ totalReward: 0.5 }), breakdown({ totalReward: 1.0 }), breakdown({ totalReward: 0.9 })]);
    expect(flags).toHaveLength(0);
  });
});

describe('shaping terms', () => {
  it('format reward maps score into [−w, +w]', () => {
    const t = traj();
    const o: VerifierOutcome[] = [{ verifierId: 'f', kind: 'trajectory-format', passed: true, score: 1, reason: '', durationMs: 0 }];
    expect(formatRewardFor(t, o, 0.1)).toBeCloseTo(0.1, 10);
    expect(formatRewardFor(t, [{ ...o[0], score: 0 }], 0.1)).toBeCloseTo(-0.1, 10);
    expect(formatRewardFor(t, o, 0)).toBe(0);
  });
  it('verbose answers halve the format bonus', () => {
    const long = traj({ finalAnswer: 'x'.repeat(3000) });
    const o: VerifierOutcome[] = [{ verifierId: 'f', kind: 'trajectory-format', passed: true, score: 1, reason: '', durationMs: 0 }];
    expect(formatRewardFor(long, o, 0.1)).toBeCloseTo(0.05, 10);
  });
  it('structural score fallback when no format verifier ran', () => {
    const good = traj();
    const s = formatRewardFor(good, [], 0.1);
    expect(s).toBeGreaterThan(0);
    const invalidTool = traj({
      turns: [{ role: 'assistant', content: '', toolCalls: [{ id: '1', name: 'x', argumentsJson: '{bad' }], tokenCount: 1 }],
      finalAnswer: '',
    });
    expect(formatRewardFor(invalidTool, [], 0.1)).toBeLessThan(0);
  });
  it('step penalty counts assistant steps beyond freeSteps', () => {
    const turns = Array.from({ length: 12 }, () => ({ role: 'assistant', content: 'a', tokenCount: 1 } as never));
    const t = traj({ turns });
    expect(stepPenaltyFor(t, 0.01, 8)).toBeCloseTo(-0.04, 10);
    expect(stepPenaltyFor(t, 0, 8)).toBe(0);
  });
  it('give-up penalty applies only without code', () => {
    expect(giveUpPenaltyFor(traj({ finalAnswer: 'I cannot solve this task.' }), [], -1)).toBe(-1);
    expect(giveUpPenaltyFor(traj({ finalAnswer: 'I cannot solve this task.\n```js\nlet x=1;\n```' }), [], -1)).toBe(0);
    expect(giveUpPenaltyFor(traj({ finalAnswer: 'all good' }), [], -1)).toBe(0);
  });
  it('token penalty scales with excess tokens', () => {
    const t = traj({ totalTokens: 6000 });
    expect(tokenPenaltyFor(t, 5000, 0.01)).toBeCloseTo(-0.01, 10);
    expect(tokenPenaltyFor(t, 7000, 0.01)).toBe(0);
  });
});
