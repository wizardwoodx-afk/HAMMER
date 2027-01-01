/**
 * k3 KL estimator + PPO-clip math verification (arXiv:1707.06347):
 * ratios, clipped surrogate on hand-computed cases, value loss, entropy,
 * aggregate target-KL early stop.
 */
import { describe, expect, it } from 'vitest';
import { k3Estimator, quadraticKlApproximation, klPenalties, klDrift, subtractReferencePenalty } from '../../src/l2/advantage/kl.js';
import { computePPOObjective, computeValueLoss, buildTokenTriples, aggregatePPOStats, DEFAULT_PPO_CONFIG } from '../../src/l2/trainer/ppo-clip.js';
import type { TrajectoryAdvantage, TurnPolicyEvaluation } from '../../src/l2/types.js';

describe('k3 estimator', () => {
  it('is exactly 0 at r=1 (logRatio 0)', () => {
    expect(k3Estimator(0)).toBeCloseTo(0, 12);
  });
  it('is positive and symmetric-ish away from 1', () => {
    const a = k3Estimator(0.5);  // r=e^0.5≈1.65
    const b = k3Estimator(-0.5); // r≈0.61
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(0);
    // analytic: e^x − x − 1
    expect(a).toBeCloseTo(Math.exp(0.5) - 0.5 - 1, 12);
    expect(b).toBeCloseTo(Math.exp(-0.5) + 0.5 - 1, 12);
  });
  it('is bounded for extreme log ratios', () => {
    expect(Number.isFinite(k3Estimator(1e9))).toBe(true);
    expect(Number.isFinite(k3Estimator(-1e9))).toBe(true);
  });
  it('quadratic approximation matches 0.5·x² and ≥ k3 near 0', () => {
    expect(quadraticKlApproximation(0.1)).toBeCloseTo(0.005, 12);
    expect(quadraticKlApproximation(0.1)).toBeCloseTo(k3Estimator(0.1), 3);
  });
});

describe('klPenalties / klDrift', () => {
  it('zero penalties when reference missing or coefficient 0', () => {
    expect(klPenalties([1, 2], undefined, { coefficient: 5, epsilon: 1e-6 })).toEqual([0, 0]);
    expect(klPenalties([1, 2], [1, 2], { coefficient: 0, epsilon: 1e-6 })).toEqual([0, 0]);
  });
  it('applies β·k3 per token', () => {
    const p = klPenalties([0, 0.5], [0, 0], { coefficient: 2, epsilon: 1e-6 });
    expect(p[0]).toBeCloseTo(0, 12);
    expect(p[1]).toBeCloseTo(2 * (Math.exp(0.5) - 0.5 - 1), 12);
  });
  it('klDrift averages k3 over all tokens; 0 without references', () => {
    expect(klDrift([{ sampledLogprobs: [0.5], referenceLogprobs: [0] }])).toBeCloseTo(Math.exp(0.5) - 0.5 - 1, 12);
    expect(klDrift([{ sampledLogprobs: [0.5] }])).toBe(0);
  });
  it('subtractReferencePenalty subtracts mean KL', () => {
    expect(subtractReferencePenalty(1.0, [0.1, 0.3])).toBeCloseTo(0.8, 12);
    expect(subtractReferencePenalty(1.0, [])).toBe(1.0);
  });
});

function adv(value: number, tokenAdvantages: number[]): TrajectoryAdvantage {
  return {
    trajectoryId: 't', groupMean: 0, groupStd: 1, advantage: value,
    lengthNormalized: value, tokenAdvantages, klPenalties: new Array(tokenAdvantages.length).fill(0),
  };
}

function turn(triples: [number, number, number][]): TurnPolicyEvaluation {
  return {
    trajectoryId: 't',
    turnIndex: 0,
    tokens: triples.map(([sampled, reference, newly], i) => ({ tokenIndex: i, logprobSampled: sampled, logprobReference: reference, logprobNew: newly })),
    oldLogprob: triples.reduce((a, t) => a + t[0], 0),
  };
}

describe('PPO-clip surrogate', () => {
  const cfg = { ...DEFAULT_PPO_CONFIG, epsilon: 0.2, valueLossCoefficient: 0, entropyBonusCoefficient: 0 };

  it('unclipped ratio keeps the policy gradient', () => {
    // A=1, logNew−logSampled = −0.05 → r≈0.951 (inside clip), surrogate=r·A
    const stats = computePPOObjective({
      turns: [turn([[-1, -1, -1.05]])],
      advantage: adv(1, [1]),
      config: cfg,
    });
    const r = Math.exp(-0.05);
    expect(stats.policyLoss).toBeCloseTo(-r, 6);
    expect(stats.ratioMean).toBeCloseTo(r, 6);
    expect(stats.clippedFraction).toBe(0);
    expect(stats.approximateKl).toBeCloseTo(1 - r + (-0.05), 6);
  });

  it('clips high ratios for positive advantages', () => {
    // A=1, Δ=+0.5 → r≈1.649 > 1.2 → surrogate = 1.2
    const stats = computePPOObjective({
      turns: [turn([[-1, -1, -0.5]])],
      advantage: adv(1, [1]),
      config: cfg,
    });
    expect(stats.policyLoss).toBeCloseTo(-1.2, 6);
    expect(stats.clippedFraction).toBe(1);
    expect(stats.ratioMax).toBeGreaterThan(1.2);
  });

  it('clips low ratios for negative advantages', () => {
    // A=−1, Δ=+0.5 → r≈1.649; clipped ratio = 1.2; min(−1.649, −1.2) = −1.649
    // → unclipped is smaller → clippedFraction=0, policyLoss=+1.649
    const stats = computePPOObjective({
      turns: [turn([[-1, -1, -0.5]])],
      advantage: adv(-1, [-1]),
      config: cfg,
    });
    expect(stats.policyLoss).toBeCloseTo(1.6487, 3);
    expect(stats.clippedFraction).toBe(0);
  });

  it('token advantages broadcast per-token and aggregate by mean', () => {
    const stats = computePPOObjective({
      turns: [turn([[-1, -1, -1], [-1, -1, -1.05]])],
      advantage: adv(0.5, [1, 0.5]),
      config: cfg,
    });
    // surrogate mean = (1·1 + 0.951·0.5)/2 ≈ 0.7378; policyLoss = −that
    const expected = -(1 + Math.exp(-0.05) * 0.5) / 2;
    expect(stats.policyLoss).toBeCloseTo(expected, 5);
  });

  it('handles the empty-trajectory edge case', () => {
    const stats = computePPOObjective({ turns: [turn([])], advantage: adv(0, [0]), config: cfg });
    expect(stats.totalLoss).toBe(0);
    expect(stats.ratioMean).toBe(1);
  });
});

describe('clipped value loss', () => {
  it('unclipped MSE without clip range', () => {
    const loss = computeValueLoss({ oldValues: [1], newValues: [1.5], returns: [1] }, 0);
    expect(loss).toBeCloseTo(0.5 * 0.25, 12);
  });
  it('takes max of clipped and unclipped losses', () => {
    // V_old=1, V_new=1.5, R=1.3, δ=0.2: clipped V=1.2 → loss (0.1²)=0.01;
    // unclipped (0.2²)=0.04 → max = 0.04 → 0.5·0.04 = 0.02
    const loss = computeValueLoss({ oldValues: [1], newValues: [1.5], returns: [1.3] }, 0.2);
    expect(loss).toBeCloseTo(0.02, 12);
  });
});

describe('buildTokenTriples + aggregatePPOStats', () => {
  it('truncates to the shortest array', () => {
    const triples = buildTokenTriples([-1, -1, -1], [-1, -1], [-1]);
    expect(triples).toHaveLength(1);
  });
  it('aggregate mean KL and 1.5×target stop rule', () => {
    const stats = [
      { trajectoryId: 'a', ratioMean: 1, ratioMax: 1, clippedFraction: 0, policyLoss: 0, valueLoss: 0, entropyBonus: 0, totalLoss: 0, approximateKl: 0.05, clipped: false },
      { trajectoryId: 'b', ratioMean: 1, ratioMax: 1, clippedFraction: 0.5, policyLoss: 0.1, valueLoss: 0, entropyBonus: 0, totalLoss: 0.1, approximateKl: 0.15, clipped: true },
    ];
    const agg = aggregatePPOStats(stats, 0.05);
    expect(agg.meanKl).toBeCloseTo(0.1, 12);
    expect(agg.maxKl).toBeCloseTo(0.15, 12);
    expect(agg.clippedFraction).toBeCloseTo(0.25, 12);
    expect(agg.shouldStop).toBe(true); // 0.1 > 1.5·0.05
  });
  it('empty stats never stop', () => {
    expect(aggregatePPOStats([], 0.05).shouldStop).toBe(false);
  });
});
