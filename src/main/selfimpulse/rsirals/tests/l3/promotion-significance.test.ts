/**
 * Promotion significance: the paired sign test must return the UPPER tail
 * (evidence the challenger is better) and the distillation bootstrap must
 * report the tail for the observed direction, so a clearly better candidate
 * gets p ≈ 0 and a clearly worse one gets p ≈ 0 with a rollback verdict.
 */
import { describe, expect, it } from 'vitest';
import { pairedSignTest } from '../../src/l3/search/ab-test.js';
import { DistillEvalHarness } from '../../src/l3/distill/eval-harness.js';

describe('pairedSignTest', () => {
  it('a clean challenger sweep is significant, not p ≈ 1', () => {
    const p = pairedSignTest(10, 0, 0);
    expect(p).toBeGreaterThan(0);
    expect(p).toBeLessThan(0.01);
  });

  it('an even split is not significant', () => {
    expect(pairedSignTest(5, 0, 5)).toBeCloseTo(0.5, 6);
  });

  it('wins and losses are complementary tails', () => {
    expect(pairedSignTest(8, 0, 2) + pairedSignTest(2, 0, 8)).toBeCloseTo(1, 6);
  });
});

describe('DistillEvalHarness.compareScores', () => {
  const harness = new DistillEvalHarness({ bootstrapSamples: 200, seed: 7 });

  it('promotes a clearly better candidate (small p)', () => {
    const r = harness.compareScores([0.5, 0.5, 0.5, 0.5], [0.6, 0.6, 0.6, 0.6]);
    expect(r.meanDelta).toBeCloseTo(0.1);
    expect(r.pValue).toBeLessThan(0.05);
    expect(r.verdict).toBe('promote');
  });

  it('rolls back a clearly worse candidate', () => {
    const r = harness.compareScores([0.6, 0.6, 0.6, 0.6], [0.5, 0.5, 0.5, 0.5]);
    expect(r.pValue).toBeLessThan(0.05);
    expect(r.verdict).toBe('rollback');
  });

  it('identical scores stay inconclusive', () => {
    const r = harness.compareScores([0.5, 0.5], [0.5, 0.5]);
    expect(r.significant).toBe(false);
    expect(r.verdict).toBe('inconclusive');
  });
});
