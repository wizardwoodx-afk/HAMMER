// Behavioral tests for the simulation lab. Assertions check real output of
// the generators, evaluator, engine and analysis passes. Clocks and seeds are
// injected; no test relies on wall time or ambient randomness.

import { describe, expect, it } from 'vitest';

import { compareArtifacts, artifactFromOutcome } from './compare';
import { runScenario } from './engine';
import { compileExpression, evaluateExpression, SimExpressionError } from './expr';
import { runMonteCarlo } from './montecarlo';
import { evaluatePolicy } from './policy';
import { createRng, deriveSeed, fnv1a32, seedFromString, seedProbe, splitmix32 } from './rng';
import { scenarioHash, resolveObjective, validateScenarioDefinition } from './scenario';
import { buildSweepDesign, runSensitivity } from './sensitivity';
import { ConvergenceTracker, histogram, quantile, summarize, welchTTest } from './stats';
import { alignSnapshotToScenario, diffAnalytics, diffSnapshots, validateSnapshot } from './twin';
import type { PolicyVariant, ScenarioDefinition } from './types';

function scenario(overrides: Partial<ScenarioDefinition> = {}): ScenarioDefinition {
  return {
    name: 'counter',
    params: { gain: 1 },
    entities: [{
      id: 'counter',
      attrs: { value: { kind: 'number', initial: 0 } },
      update: { value: 'counter.value + 1' }
    }],
    metrics: [{ id: 'throughput', expr: 'counter.value', kind: 'cumulative', stat: 'last', objective: 'maximize' }],
    horizon: { ticks: 4 },
    ...overrides
  };
}

const fixedClock = (): number => 1_000;

describe('seeded random generation', () => {
  it('produces identical series for identical seeds and kind', () => {
    expect(seedProbe('mulberry32', 42, 8)).toEqual(seedProbe('mulberry32', 42, 8));
    expect(seedProbe('mulberry32', 42, 8)).not.toEqual(seedProbe('mulberry32', 43, 8));
    expect(seedProbe('pcg32', 7, 5)).toEqual(seedProbe('pcg32', 7, 5));
  });

  it('derives stable seeds and forks without perturbing the parent stream', () => {
    expect(deriveSeed(10, 3, 'flow:a')).toBe(deriveSeed(10, 3, 'flow:a'));
    expect(deriveSeed(10, 3, 'flow:a')).not.toBe(deriveSeed(10, 3, 'flow:b'));
    const parent = createRng(99);
    const first = parent.next();
    const child = parent.fork('child');
    expect(parent.next()).not.toBeNaN();
    expect(child.kind).toBe(parent.kind);
    expect(createRng(99).next()).toBe(first);
  });

  it('keeps all distribution draws finite and in bounds', () => {
    const rng = createRng(1234);
    for (let i = 0; i < 100; i++) {
      expect(rng.next()).toBeGreaterThanOrEqual(0);
      expect(rng.next()).toBeLessThan(1);
      expect(rng.uniformInt(1, 5)).toBeGreaterThanOrEqual(1);
      expect(rng.int(4)).toBeLessThan(4);
      expect(Number.isFinite(rng.normal(0, 1))).toBe(true);
      expect(rng.poisson(3)).toBeGreaterThanOrEqual(0);
      expect(rng.discreteChoice([1, 2, 3])).toBeLessThan(3);
      expect(Number.isFinite(rng.gamma(2, 1))).toBe(true);
    }
    expect(rng.shuffle([1, 2, 3, 4])).toHaveLength(4);
  });

  it('hashes text deterministically for default seeds', () => {
    expect(fnv1a32('abc')).toBe(fnv1a32('abc'));
    expect(seedFromString('abc')).toBe(seedFromString('abc'));
    expect(splitmix32(1)).toBe(splitmix32(1));
  });
});

describe('safe expressions and scenario validation', () => {
  it('evaluates numeric truth, ternary and short-circuit logic', () => {
    const scope = { root: { a: 2, b: 0, label: 'x' }, params: { gain: 3 } };
    expect(evaluateExpression(compileExpression('a + gain * 2'), scope)).toBe(8);
    expect(evaluateExpression(compileExpression('b ? 1 : 2'), scope)).toBe(2);
    expect(evaluateExpression(compileExpression('b && (1 / b)'), scope)).toBe(0);
    expect(evaluateExpression(compileExpression('if(a > 1, max(a, gain), 0)'), scope)).toBe(3);
  });

  it('rejects malformed expressions and unknown identifiers without executing them', () => {
    expect(() => compileExpression('a +')).toThrow(SimExpressionError);
    expect(() => evaluateExpression(compileExpression('missing.value'), { root: {} })).toThrow(SimExpressionError);
  });

  it('saturates transient numeric faults and records a warning', () => {
    const warnings: string[] = [];
    const value = evaluateExpression(compileExpression('1 / b'), {
      root: { b: 0 }, onWarn: (message) => warnings.push(message)
    });
    expect(value).toBe(0);
    expect(warnings.length).toBeGreaterThan(0);
  });

  it('collects validation issues across a malformed scenario', () => {
    const invalid = scenario({
      name: '',
      horizon: { ticks: 0 },
      entities: [],
      metrics: [{ id: 'bad metric', expr: 'unknown.attr' }]
    });
    const result = validateScenarioDefinition(invalid);
    expect(result.ok).toBe(false);
    const codes = result.issues.map((issue) => issue.code);
    expect(codes).toEqual(expect.arrayContaining(['name.required', 'horizon.ticks', 'entities.required', 'metric.ident', 'expr.reference']));
    expect(validateScenarioDefinition(scenario()).ok).toBe(true);
  });

  it('hashes canonical scenario JSON and resolves the objective', () => {
    const first = scenario();
    const reordered = { ...first, params: { gain: 1 }, name: first.name } as ScenarioDefinition;
    expect(scenarioHash(first)).toBe(scenarioHash(reordered));
    expect(scenarioHash(first)).not.toBe(scenarioHash(scenario({ name: 'other' })));
    expect(resolveObjective(first)).toMatchObject({ metricId: 'throughput', stat: 'last', direction: 'maximize' });
    expect(resolveObjective(scenario({ metrics: [] }))).toBeNull();
  });
});

describe('discrete-tick engine', () => {
  it('runs deterministically from a seed and injected clock', async () => {
    const definition = scenario();
    const first = await runScenario(definition, { seed: 7, now: fixedClock });
    const second = await runScenario(definition, { seed: 7, now: fixedClock });
    expect(first.status).toBe('completed');
    expect(first.ticksExecuted).toBe(4);
    expect(second.metrics).toEqual(first.metrics);
    expect(second.finalState).toEqual(first.finalState);
    expect(first.metrics.throughput.last).toBe(4);
    expect(first.manifest.seed).toBe(7);
    expect(first.durationMs).toBe(0);
  });

  it('respects cancel probes and tick limits', async () => {
    const cancelled = await runScenario(scenario(), {
      seed: 1, now: fixedClock, shouldCancel: () => true
    });
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.ticksExecuted).toBe(0);
    const limited = await runScenario(scenario(), { seed: 1, now: fixedClock, tickLimit: 2 });
    expect(limited.ticksExecuted).toBe(2);
  });

  it('executes arrival events and capacity-constrained flows', async () => {
    const definition = scenario({
      entities: [
        { id: 'source', attrs: { stock: { kind: 'number', initial: 0 } }, update: { stock: 'source.stock + 2' } },
        { id: 'sink', attrs: { total: { kind: 'number', initial: 0 } } }
      ],
      events: [{ id: 'arrivals', kind: 'arrival', target: 'source.stock', effectExpr: '1', rateExpr: '1' }],
      flows: [{ id: 'move', from: 'source', to: 'sink', sourceAttr: 'stock', sinkAttr: 'total', fixedRate: 1, capacity: 1 }],
      metrics: [{ id: 'moved', expr: 'sink.total', stat: 'last' }],
      horizon: { ticks: 3 }
    });
    const outcome = await runScenario(definition, { seed: 11, now: fixedClock });
    expect(outcome.metrics.moved.last).toBe(3);
    expect(outcome.events.some((entry) => entry.eventId === 'arrivals')).toBe(true);
    expect((outcome.finalState['source'] as Record<string, number>)['stock']).toBeGreaterThan(0);
  });

  it('stops early when a halt condition fires', async () => {
    const definition = scenario({ halts: [{ id: 'enough', expr: 'counter.value >= 2' }] });
    const outcome = await runScenario(definition, { seed: 1, now: fixedClock });
    expect(outcome.status).toBe('halted');
    expect(outcome.halt?.haltId).toBe('enough');
    expect(outcome.ticksExecuted).toBe(2);
  });

  it('starts from an aligned digital-twin state', async () => {
    const definition = scenario();
    const outcome = await runScenario(definition, {
      seed: 1, now: fixedClock, initialState: { counter: { value: 10 } }
    });
    expect(outcome.metrics.throughput.last).toBe(14);
  });
});

describe('statistics', () => {
  it('computes quantiles, summaries and histograms deterministically', () => {
    expect(quantile([1, 2, 3, 4, 5], 0.5)).toBe(3);
    const summary = summarize('x', [1, 2, 3, 4], 'gauge');
    expect(summary.mean).toBe(2.5);
    expect(summary.min).toBe(1);
    expect(summary.max).toBe(4);
    const shape = histogram([1, 2, 3, 4], 2);
    expect(shape.buckets).toHaveLength(2);
    expect(shape.buckets.reduce((acc, bucket) => acc + bucket.count, 0)).toBe(4);
  });

  it('detects convergence once the window means stabilize', () => {
    const tracker = new ConvergenceTracker(5, 0.01);
    let detectedAt: number | null = null;
    for (let i = 0; i < 30; i++) {
      if (tracker.push(2 + (i % 2 === 0 ? 0.001 : -0.001)) && detectedAt === null) detectedAt = i;
    }
    expect(tracker.converged).toBe(true);
    expect(detectedAt).not.toBeNull();
    expect(tracker.report().lastDelta).toBeLessThanOrEqual(0.01);
  });

  it('reports Welch evidence for clearly separated samples', () => {
    const result = welchTTest([1, 2, 3, 4, 5], [10, 11, 12, 13, 14]);
    expect(result).not.toBeNull();
    expect(result!.t).toBeLessThan(0);
    expect(result!.pValue).toBeLessThan(0.05);
    expect(welchTTest([1], [2, 3])).toBeNull();
  });
});

describe('Monte Carlo, sensitivity and policy analyses', () => {
  it('runs a seeded batch with convergence and bounded sample counts', async () => {
    const constant = scenario({ metrics: [{ id: 'steady', expr: '2', stat: 'mean', objective: 'maximize' }] });
    const result = await runMonteCarlo({ scenario: constant, runs: 60, stopOnConvergence: true, histogramBuckets: 5 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.executed).toBeGreaterThanOrEqual(2);
    expect(result.value.executed).toBeLessThanOrEqual(60);
    expect(result.value.convergence.converged).toBe(true);
    expect(result.value.objectiveMetric).toBe('steady');
    expect(result.value.histogram?.buckets).toHaveLength(5);
    expect(result.value.perRun).toHaveLength(result.value.executed);
  });

  it('caps requested runs at the hard limit', async () => {
    const result = await runMonteCarlo({ scenario: scenario({ horizon: { ticks: 1 } }), runs: 999_999 });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.requested).toBe(5_000);
  });

  it('builds paired sweep arms and ranks the dominant parameter', async () => {
    const design = buildSweepDesign([
      { name: 'gain', low: 1, high: 10 }, { name: 'unused', low: 0, high: 5 }
    ], { gain: 1 }, 'oat');
    expect(design.arms.map((arm) => arm.key)).toEqual(['baseline', 'gain=low', 'gain=high', 'unused=low', 'unused=high']);

    const definition = scenario({ metrics: [{ id: 'score', expr: 'params.gain * 2', objective: 'maximize' }] });
    const result = await runSensitivity({
      scenario: definition, mode: 'sobol-lite', seeds: 3,
      parameters: [{ name: 'gain', low: 1, high: 10 }, { name: 'unused', low: 0, high: 5 }]
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.tornado[0].param).toBe('gain');
    expect(result.value.tornado[0].influence).toBe(1);
    expect(result.value.tornado[1].swing).toBe(0);
    expect(result.value.sobol?.length).toBe(2);
    expect(result.value.runsExecuted).toBe(3 * 5);
  });

  it('rejects sobol-lite with fewer than two parameters', async () => {
    const result = await runSensitivity({
      scenario: scenario(), mode: 'sobol-lite', seeds: 2,
      parameters: [{ name: 'gain', low: 1, high: 2 }]
    });
    expect(result.ok).toBe(false);
  });

  it('compares variants on paired seeds and recommends the feasible winner', async () => {
    const definition = scenario({ metrics: [{ id: 'score', expr: 'params.gain', objective: 'maximize' }] });
    const variants: PolicyVariant[] = [
      { id: 'low', name: 'Low', overlay: { gain: 1 }, constraints: ['objective >= 1'] },
      { id: 'high', name: 'High', overlay: { gain: 10 }, constraints: ['objective >= 1'] }
    ];
    const result = await evaluatePolicy({ scenario: definition, variants, seeds: 4 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.variants.every((variant) => variant.feasible)).toBe(true);
    expect(result.value.recommendation.variantId).toBe('high');
    expect(result.value.pairwise).toHaveLength(1);
    expect(result.value.pairwise[0].winsB).toBe(4);

    const constrained = await evaluatePolicy({
      scenario: definition, variants: [
        { id: 'ok', name: 'Ok', overlay: { gain: 1 }, constraints: ['objective >= 1'] },
        { id: 'bad', name: 'Bad', overlay: { gain: 10 }, constraints: ['objective < 0'] }
      ], seeds: 4
    });
    expect(constrained.ok && constrained.value.recommendation.variantId).toBe('ok');
  });

  it('reports per-variant constraint pass rates', async () => {
    const definition = scenario({ metrics: [{ id: 'score', expr: 'params.gain', objective: 'maximize' }] });
    const result = await evaluatePolicy({
      scenario: definition, seeds: 3,
      variants: [{ id: 'only', name: 'Only', overlay: { gain: 2 }, constraints: ['objective >= 2', 'objective > 5'] }]
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const rates = result.value.variants[0].constraints.map((row) => row.passRate);
    expect(rates).toEqual([1, 0]);
    expect(result.value.variants[0].feasible).toBe(false);
  });
});

describe('digital twin and comparison', () => {
  it('validates snapshots, diffs them and analyzes drift', () => {
    const a = validateSnapshot({ name: 'a', entities: [{ id: 'counter', attrs: { value: 3 } }] });
    const b = validateSnapshot({ name: 'b', entities: [{ id: 'counter', attrs: { value: 5 } }] });
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(validateSnapshot({ name: '', entities: [] }).ok).toBe(false);
    const diff = diffSnapshots(a.value, b.value);
    expect(diff.changedAttrs).toBe(1);
    expect(diff.maxAbsDrift).toBe(2);
    expect(diff.topEntity).toBe('counter');
    const analytics = diffAnalytics(a.value, b.value);
    expect(analytics.totals.shared).toBe(1);
    expect(analytics.topAttrs[0].absDelta).toBe(2);
    expect(analytics.relBands.aboveTenPct).toBe(1);
  });

  it('aligns snapshot values to a scenario model', () => {
    const snapshot = validateSnapshot({
      name: 'capture', entities: [
        { id: 'counter', attrs: { value: 7, unknown: 1 } },
        { id: 'ghost', attrs: { value: 2 } }
      ]
    });
    expect(snapshot.ok).toBe(true);
    if (!snapshot.ok) return;
    const aligned = alignSnapshotToScenario(scenario(), snapshot.value);
    expect(aligned.report.matchedEntities).toBe(1);
    expect(aligned.report.appliedValues).toBe(1);
    expect(aligned.report.snapshotOnlyEntities).toEqual(['ghost']);
    expect((aligned.state['counter'] as Record<string, number>)['value']).toBe(7);
  });

  it('compares two runs with deltas, regime detection and markdown', async () => {
    const low = await runScenario(scenario({ params: { gain: 1 } }), { seed: 1, now: fixedClock });
    const high = await runScenario(scenario({ params: { gain: 10 }, metrics: [{ id: 'throughput', expr: 'counter.value + params.gain', stat: 'last' }] }), { seed: 1, now: fixedClock });
    const result = compareArtifacts(
      artifactFromOutcome('run', 'baseline', low),
      artifactFromOutcome('run', 'variant', high),
      { window: 2 }
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const report = result.value;
    expect(report.kind).toBe('run-run');
    const delta = report.deltas.find((row) => row.metric === 'throughput');
    expect(delta?.direction).toBe('up');
    expect(delta?.delta).toBeGreaterThan(0);
    expect(report.verdict).toContain('baseline -> variant');
    expect(report.markdown).toContain('| metric |');
    expect(compareArtifacts(artifactFromOutcome('run', 'a', low), artifactFromOutcome('run', 'b', high), { metrics: ['absent'] }).ok).toBe(false);
  });
});
