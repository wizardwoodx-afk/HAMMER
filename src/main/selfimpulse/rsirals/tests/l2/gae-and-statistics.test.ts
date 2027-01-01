/**
 * GAE(λ) hand-computed recursion + running normalizer + statistics layer:
 * Welford accumulators, deterministic bootstrap CIs, exact paired permutation
 * tests, Wilson intervals, Cohen's d (papers: arXiv:1506.02438, Wilson 1927).
 */
import { describe, expect, it } from 'vitest';
import {
  estimateGAE,
  estimateGAEBatch,
  gaeFromTurnValues,
  DEFAULT_GAE_CONFIG,
} from '../../src/l2/advantage/gae.js';
import { RunningNormalizer, DomainNormalizers } from '../../src/l2/advantage/running-normalizer.js';
import {
  WelfordAccumulator,
  bootstrapMeanCI,
  pairedPermutationTest,
  wilsonInterval,
  cohensD,
  percentile,
  zScoreForLevel,
} from '../../src/l2/metrics/statistics.js';

describe('GAE(λ)', () => {
  const cfg: typeof DEFAULT_GAE_CONFIG = { ...DEFAULT_GAE_CONFIG, whiten: false };

  it('recursion matches the hand-computed two-step case (γ=1, λ=1)', () => {
    // V=[0, 0.5], no per-turn rewards, terminal R=1:
    // δ0 = V1−V0 = 0.5, δ1 = R−V1 = 0.5 → A1 = 0.5, A0 = δ0+δ1 = 1.0
    const out = gaeFromTurnValues([0, 0.5], [0, 0], 1, { ...cfg, gamma: 1, lambda: 1 });
    expect(out.deltas[0]).toBeCloseTo(0.5, 12);
    expect(out.deltas[1]).toBeCloseTo(0.5, 12);
    expect(out.advantages[1]).toBeCloseTo(0.5, 12);
    expect(out.advantages[0]).toBeCloseTo(1.0, 12);
    expect(out.returns[0]).toBeCloseTo(1.0, 12);
    expect(out.returns[1]).toBeCloseTo(1.0, 12);
  });

  it('λ decay shrinks credit to earlier turns', () => {
    // γ=λ=0.5: A0 = δ0 + 0.25·δ1
    const out = gaeFromTurnValues([0, 0.5], [0, 0], 1, { ...cfg, gamma: 0.5, lambda: 0.5 });
    expect(out.advantages[0]).toBeCloseTo(0.5 + 0.25 * 0.5, 12);
    expect(out.advantages[1]).toBeCloseTo(0.5, 12);
  });

  it('per-turn rewards add into the terminal step', () => {
    const out = gaeFromTurnValues([0, 0], [0.3, 0.2], 0.5, { ...cfg, gamma: 1, lambda: 1 });
    // δ1 = r1 + R − V1 = 0.7; δ0 = V1−V0 + r0 = 0.3 → A1=0.7, A0=1.0
    expect(out.advantages[1]).toBeCloseTo(0.7, 12);
    expect(out.advantages[0]).toBeCloseTo(1.0, 12);
  });

  it('estimateGAEBatch whitens advantages to zero mean', () => {
    const { trajectories, mean, std } = estimateGAEBatch(
      [
        { trajectoryId: 'a', turnValues: [0, 0], terminalReward: 1 },
        { trajectoryId: 'b', turnValues: [0, 0], terminalReward: 0 },
      ],
      DEFAULT_GAE_CONFIG,
    );
    const all = trajectories.flatMap((t) => t.advantages);
    expect(std).toBeGreaterThan(0);
    void mean;
    const observedMean = all.reduce((s, x) => s + x, 0) / all.length;
    expect(observedMean).toBeCloseTo(0, 10);
  });

  it('rejects mismatched reward/value lengths', () => {
    expect(() => gaeFromTurnValues([0, 0], [0], 1, cfg)).toThrow(/length/);
  });

  it('estimateGAE passes through ids', () => {
    const out = estimateGAE({ trajectoryId: 'x', turnValues: [0.5], terminalReward: 1 }, cfg);
    expect(out.trajectoryId).toBe('x');
    expect(out.advantages).toHaveLength(1);
  });
});

describe('RunningNormalizer', () => {
  it('matches batch statistics after observation', () => {
    const n = new RunningNormalizer();
    n.observe([1, 2, 3, 4, 5]);
    expect(n.getMean()).toBeCloseTo(3, 12);
    expect(n.getVariance()).toBeCloseTo(2, 12); // population variance
    const whitened = n.normalizeAll([1, 5]);
    expect(whitened[0]).toBeCloseTo(-2 / (Math.sqrt(2) + 1e-6), 10);
    expect(whitened[1]).toBeCloseTo(2 / (Math.sqrt(2) + 1e-6), 10);
  });

  it('checkpoints round-trip', () => {
    const n = new RunningNormalizer();
    n.observe([1, 2, 3]);
    const state = n.exportState();
    const restored = new RunningNormalizer();
    restored.importState(state);
    expect(restored.getMean()).toBeCloseTo(n.getMean(), 12);
    expect(restored.getCount()).toBe(n.getCount());
  });

  it('throws on non-finite observations', () => {
    const n = new RunningNormalizer();
    expect(() => n.observe([Number.NaN])).toThrow(/non-finite/);
  });

  it('DomainNormalizers keys statistics per domain', () => {
    const d = new DomainNormalizers();
    d.observe('math', [1, 1, 1, 1]);
    d.observe('code', [0, 0, 0, 0]);
    expect(d.normalize('math', 1)).toBeCloseTo(0, 10);
    expect(d.normalize('code', 1)).toBeGreaterThan(1);
    expect(d.listDomains()).toEqual(['math', 'code']);
    expect(d.normalize('unseen', 5)).toBe(5); // no stats → identity
  });
});

describe('statistics', () => {
  it('Welford matches direct computation', () => {
    const w = new WelfordAccumulator();
    w.pushAll([2, 4, 4, 4, 5, 5, 7, 9]);
    expect(w.meanValue()).toBeCloseTo(5, 12);
    expect(w.variance()).toBeCloseTo(32 / 7, 12); // sample variance (n−1)
    expect(w.std()).toBeCloseTo(Math.sqrt(32 / 7), 12);
    expect(w.countValue).toBe(8);
  });

  it('percentile is the Type-7 linear interpolation', () => {
    expect(percentile([1, 2, 3, 4], 50)).toBeCloseTo(2.5, 12);
    expect(percentile([1, 2, 3], 0)).toBe(1);
    expect(percentile([1, 2, 3], 100)).toBe(3);
    expect(percentile([1, 2, 3], 25)).toBeCloseTo(1.5, 12);
  });

  it('bootstrap CI covers the true mean and is rng-deterministic', () => {
    const rng = ((seed: number) => () => {
      seed = (seed * 48271) % 2147483647;
      return seed / 2147483647;
    })(42);
    const sample = Array.from({ length: 50 }, (_, i) => (i % 2 === 0 ? 0.2 : 0.8));
    const ci1 = bootstrapMeanCI(sample, { resamples: 500, rng });
    const ci2 = bootstrapMeanCI(sample, { resamples: 500, rng });
    expect(ci1.estimate).toBeCloseTo(0.5, 12);
    expect(ci1.lower).toBeLessThan(0.5);
    expect(ci1.upper).toBeGreaterThan(0.5);
    expect(ci1.lower).toBeCloseTo(ci2.lower, 15);
    expect(ci1.upper).toBeCloseTo(ci2.upper, 15);
  });

  it('paired permutation test: exact p-value on a hand-computed case', () => {
    // diffs = [2, 1, 0]: observed mean = 1. Sign-flip enumeration of 8
    // assignments: |mean| ≥ 1 ⇔ |sum| ≥ 3 occurs for 4 → p = 0.5.
    const result = pairedPermutationTest([3, 2, 1], [1, 1, 1]);
    expect(result.meanDifference).toBeCloseTo(1, 12);
    expect(result.permutations).toBe(8);
    expect(result.pValue).toBeCloseTo(0.5, 12);
    expect(result.significant).toBe(false);
  });

  it('paired permutation test detects a large consistent improvement', () => {
    const a = [1, 1, 1, 1, 1, 1];
    const b = [0, 0, 0, 0, 0, 0];
    const result = pairedPermutationTest(a, b);
    // Both the all-+ and all-− assignments reach the observed |mean| → 2/64.
    expect(result.pValue).toBeCloseTo(2 / 64, 12);
    expect(result.significant).toBe(true);
  });

  it('throws on length-mismatched pairs', () => {
    expect(() => pairedPermutationTest([1, 2], [1])).toThrow(/equal lengths/);
  });

  it('Wilson interval brackets the sample proportion and shrinks with n', () => {
    const small = wilsonInterval(5, 10);
    const large = wilsonInterval(500, 1000);
    expect(small.lower).toBeLessThan(0.5);
    expect(small.upper).toBeGreaterThan(0.5);
    expect(small.upper - small.lower).toBeGreaterThan(large.upper - large.lower);
    const zero = wilsonInterval(0, 10);
    expect(zero.lower).toBe(0);
    expect(zero.upper).toBeLessThan(0.4);
  });

  it('z table and Cohen’s d', () => {
    expect(zScoreForLevel(0.95)).toBeCloseTo(1.96, 6);
    expect(zScoreForLevel(0.99)).toBeCloseTo(2.5758, 6);
    expect(cohensD([1, 2, 3, 4], [3, 4, 5, 6])).toBeCloseTo(-2 / Math.sqrt(5 / 3), 10);
    expect(cohensD([1], [1, 2])).toBe(0);
  });
});
