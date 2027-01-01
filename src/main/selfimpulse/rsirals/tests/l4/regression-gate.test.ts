/**
 * Regression gate spec (safety iron rule #3): automatic REJECT on any
 * per-suite drop, composite drop, Wilson lower-bound drop, or floor breach;
 * rejection reasons are specific and auditable.
 */
import { describe, expect, it } from 'vitest';
import { RegressionGate } from '../../src/l4/gate/regression-gate.js';
import { compareWithParent, compositeScore } from '../../src/l4/evaluation/aggregator.js';
import { SuiteEvalReportSchema, type SuiteEvalReport } from '../../src/l4/schemas.js';

function report(benchmarkId: string, meanScore: number, lowerBound = meanScore, variantId = 'child'): SuiteEvalReport {
  return SuiteEvalReportSchema.parse({
    benchmarkId,
    suiteHash: 'a'.repeat(64),
    variantId,
    seed: 1,
    outcomes: [
      { taskId: 't1', success: meanScore >= 0.5, score: meanScore, durationMs: 1, tokensUsed: 1, warnings: [] },
      { taskId: 't2', success: meanScore >= 0.5, score: meanScore, durationMs: 1, tokensUsed: 1, warnings: [] },
    ],
    stats: {
      passRate: meanScore,
      meanScore,
      passRateLowerBound: lowerBound,
      meanTokens: 1,
      totalDurationMs: 2,
      confidenceLevel: 0.95,
      n: 2,
    },
    evaluatedAt: Date.now(),
  });
}

const THRESHOLDS = {
  maxPerSuiteRegression: 0.02,
  maxCompositeRegression: 0.01,
  compositeFloor: 0.3,
  maxPassRateLowerBoundDrop: 0.03,
};

describe('RegressionGate (iron rule #3)', () => {
  it('rejects a per-suite regression beyond the threshold', () => {
    const gate = new RegressionGate(THRESHOLDS);
    const comparison = compareWithParent({
      variantId: 'child',
      parentId: 'root',
      childReports: [report('suite-a', 0.5)],
      parentReports: [report('suite-a', 0.8, 0.8, 'root')],
      options: THRESHOLDS,
    });
    const decision = gate.evaluate({ variantId: 'child', comparison, parentUnevaluated: false });
    expect(decision.passed).toBe(false);
    expect(decision.reason).toContain('suite-a');
    expect(decision.reason).toContain('dropped');
  });

  it('rejects on composite regression even when each suite stays within its own tolerance', () => {
    const gate = new RegressionGate(THRESHOLDS);
    // two suites each drop 0.015 (< 0.02 per-suite) but composite drops 0.015 (> 0.01)
    const child = [report('a', 0.6), report('b', 0.6)];
    const parent = [report('a', 0.615, 0.615, 'root'), report('b', 0.615, 0.615, 'root')];
    const comparison = compareWithParent({
      variantId: 'child', parentId: 'root', childReports: child, parentReports: parent, options: THRESHOLDS,
    });
    const decision = gate.evaluate({ variantId: 'child', comparison, parentUnevaluated: false });
    expect(decision.passed).toBe(false);
    expect(decision.reason).toContain('composite regression');
  });

  it('rejects when the Wilson lower bound drops despite a flat mean (variance gate)', () => {
    const gate = new RegressionGate(THRESHOLDS);
    const child = [report('a', 0.7, 0.3)];
    const parent = [report('a', 0.7, 0.65, 'root')];
    const comparison = compareWithParent({
      variantId: 'child', parentId: 'root', childReports: child, parentReports: parent, options: THRESHOLDS,
    });
    const decision = gate.evaluate({ variantId: 'child', comparison, parentUnevaluated: false });
    expect(decision.passed).toBe(false);
    expect(comparison.perBenchmark[0]!.regressed).toBe(true);
  });

  it('enforces the absolute composite floor even against an unevaluated parent', () => {
    const gate = new RegressionGate(THRESHOLDS);
    const comparison = compareWithParent({
      variantId: 'child', parentId: 'root', childReports: [report('a', 0.2)], parentReports: [], options: THRESHOLDS,
    });
    const decision = gate.evaluate({ variantId: 'child', comparison, parentUnevaluated: true });
    expect(decision.passed).toBe(false);
    expect(decision.reason).toContain('absolute floor');
  });

  it('accepts a clear improvement with no regressions', () => {
    const gate = new RegressionGate(THRESHOLDS);
    const child = [report('a', 0.8), report('b', 0.9)];
    const parent = [report('a', 0.7, 0.7, 'root'), report('b', 0.8, 0.8, 'root')];
    const comparison = compareWithParent({
      variantId: 'child', parentId: 'root', childReports: child, parentReports: parent, options: THRESHOLDS,
    });
    const decision = gate.evaluate({ variantId: 'child', comparison, parentUnevaluated: false });
    expect(decision.passed).toBe(true);
    expect(decision.reason).toContain('no regression');
  });

  it('aggregates weighted composite scores', () => {
    const reports = [report('a', 0.9), report('b', 0.1)];
    expect(compositeScore(reports)).toBeCloseTo(0.5, 6);
    expect(compositeScore(reports, { a: 3, b: 1 })).toBeCloseTo(0.7, 6);
  });

  it('marks improvement false when any suite regressed even if composite rose', () => {
    const comparison = compareWithParent({
      variantId: 'child',
      parentId: 'root',
      childReports: [report('a', 0.9), report('b', 0.5)],
      parentReports: [report('a', 0.6, 0.6, 'root'), report('b', 0.7, 0.7, 'root')],
      options: THRESHOLDS,
    });
    expect(comparison.compositeDelta).toBeGreaterThan(0);
    expect(comparison.anyRegression).toBe(true);
    expect(comparison.improved).toBe(false);
  });
});
