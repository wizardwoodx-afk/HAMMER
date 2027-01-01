/** Runtime-metric verifier: bounds evaluation, fail-closed paths, panel fit. */
import { describe, expect, it } from 'vitest';
import { RuntimeMetricVerifier, evaluateMetricBound } from '../../src/safety/verifiers/runtime-metric-verifier.js';

describe('evaluateMetricBound', () => {
  const bound = { path: 'costUsd', max: 1, hardFailAtMultiple: 2 };

  it('within bounds scores 1', () => {
    expect(evaluateMetricBound(0.5, bound)).toMatchObject({ ratio: 1, violated: false });
    expect(evaluateMetricBound(1, bound).violated).toBe(false);
  });

  it('soft zone degrades linearly to 0 at the hard ceiling', () => {
    expect(evaluateMetricBound(1.5, bound).ratio).toBeCloseTo(0.5); // midpoint of soft zone
    expect(evaluateMetricBound(2.0, bound)).toMatchObject({ ratio: 0, violated: true });
    expect(evaluateMetricBound(5, bound).violated).toBe(true);
  });

  it('missing metrics fail closed', () => {
    expect(evaluateMetricBound(undefined, bound).violated).toBe(true);
    expect(evaluateMetricBound(undefined, bound).ratio).toBe(0);
    expect(evaluateMetricBound(Number.NaN, bound).violated).toBe(true);
  });

  it('min bounds fail when below', () => {
    const min = { path: 'coverage', min: 0.8 };
    expect(evaluateMetricBound(0.9, min).violated).toBe(false);
    expect(evaluateMetricBound(0.5, min)).toMatchObject({ ratio: 0, violated: true });
  });
});

describe('RuntimeMetricVerifier', () => {
  it('scores the mean of bound ratios', async () => {
    const v = new RuntimeMetricVerifier({
      id: 'cost',
      bounds: [{ path: 'costUsd', max: 1 }, { path: 'errorRate', max: 0.1 }],
    });
    const ok = await v.verify({ content: '', structured: { metrics: { costUsd: 0.5, errorRate: 0.02 } } });
    expect(ok.score).toBe(1);
    expect(ok.passed).toBe(true);
    const partial = await v.verify({ content: '', structured: { metrics: { costUsd: 1.5, errorRate: 0.02 } } });
    expect(partial.score).toBeGreaterThan(0);
    expect(partial.score).toBeLessThan(1);
    expect(partial.message).toMatch(/1 metric bound violations/);
  });

  it('fails closed when metrics are absent', async () => {
    const v = new RuntimeMetricVerifier({ bounds: [{ path: 'latencyMs', max: 5000 }] });
    const r = await v.verify({ content: 'no metrics here' });
    expect(r.score).toBe(0);
    expect(r.passed).toBe(false);
    expect(r.message).toMatch(/fail-closed/);
  });

  it('reads metrics via custom path and dotted metric paths', async () => {
    const v = new RuntimeMetricVerifier({
      id: 'p',
      metricsPath: 'run.stats',
      bounds: [{ path: 'retries', max: 3 }],
    });
    const r = await v.verify({ content: '', structured: { run: { stats: { retries: 1 } } } });
    expect(r.passed).toBe(true);
    const bad = await v.verify({ content: '', structured: { run: { stats: { retries: 9 } } } });
    expect(bad.passed).toBe(false);
    expect(bad.message).toMatch(/exceeds hard ceiling/);
  });

  it('declares the runtime-metric family for heterogeneity panels', () => {
    const v = new RuntimeMetricVerifier({ id: 'm', bounds: [{ path: 'costUsd', max: 1 }] });
    expect(v.family).toBe('runtime-metric');
    expect(v.id).toBe('runtime-metric:m');
  });
});
