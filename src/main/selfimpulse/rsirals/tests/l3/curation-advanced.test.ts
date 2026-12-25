// Advanced curation tests: distribution-matching selection, length-bias
// guard, trajectory repair, programmatic verifiers, difficulty estimation,
// trajectory stores.

import { describe, it, expect } from 'vitest';
import { selectMatchingDistribution, totalVariation, taskPoolDistribution, difficultyDistribution, normalize } from '../../src/l3/curation/domain-coverage.js';
import { assessLengthBias, rankByDenseQuality, lengthStats, denseScore, tokensOf } from '../../src/l3/curation/length-bias.js';
import { detectFailurePoint, repairTrajectory, repairBatch, renderRepairedPrefix } from '../../src/l3/curation/trajectory-repair.js';
import { ExactMatchVerifier, ContainsVerifier, JsonShapeVerifier, TrajectoryFormatVerifier, finalOutput, programmaticVerifierSet } from '../../src/l3/curation/programmatic-verifiers.js';
import { DifficultyEstimator } from '../../src/l3/curation/difficulty-estimator.js';
import { JsonlTrajectoryStore, MemoryTrajectoryStore, matchesTrajectoryQuery } from '../../src/l3/trajectory-store.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeTrajectory, makeStep, makeOutcome, makeTask } from './helpers.js';

describe('distribution-matching selection', () => {
  const candidates = [
    makeTrajectory({ id: 'd1', taskId: 't1', metadata: { domain: 'coding' } }),
    makeTrajectory({ id: 'd2', taskId: 't1', metadata: { domain: 'coding' } }),
    makeTrajectory({ id: 'd3', taskId: 't2', metadata: { domain: 'research' } }),
    makeTrajectory({ id: 'd4', taskId: 't3', metadata: { domain: 'writing' } }),
  ];
  const keyOf = (t: typeof candidates[number]) => String(t.metadata?.domain ?? 'unknown');
  const qualityOf = (t: typeof candidates[number]) => t.outcome.score;

  it('matches the target distribution better than greedy', () => {
    const sel = selectMatchingDistribution(candidates, 3, { keyOf, qualityOf });
    expect(sel.selected).toHaveLength(3);
    // target from task pool has 1 coding, 1 research, 1 writing → must spread
    const domains = sel.selected.map(keyOf);
    expect(new Set(domains).size).toBe(3);
    expect(sel.targetDistance).toBeCloseTo(0, 1);
  });

  it('supports explicit target distributions', () => {
    const sel = selectMatchingDistribution(candidates, 2, { keyOf, qualityOf, target: { coding: 0.5, research: 0.5 } });
    const domains = sel.selected.map(keyOf).sort();
    expect(domains).toEqual(['coding', 'research']);
  });

  it('normalization + TV distance behave', () => {
    const a = normalize({ x: 1, y: 3 });
    expect(a['x']).toBeCloseTo(0.25);
    expect(totalVariation({ x: 1 }, { x: 1 })).toBe(0);
    expect(totalVariation({ x: 1 }, { y: 1 })).toBe(1);
    expect(Object.keys(taskPoolDistribution([makeTask({ domain: 'coding' })]))).toEqual(['coding']);
    expect(Object.keys(difficultyDistribution([makeTask({ difficulty: 'hard' })]))).toEqual(['hard']);
  });
});

describe('length-bias guard', () => {
  const short = makeTrajectory({ id: 's1', steps: [makeStep(0), makeStep(1)], tokensSpent: 300, outcome: makeOutcome({ score: 0.9 }) });
  const long = makeTrajectory({ id: 'l1', steps: Array.from({ length: 30 }, (_, i) => makeStep(i)), tokensSpent: 6000, outcome: makeOutcome({ score: 0.9 }) });
  const mid = makeTrajectory({ id: 'm1', steps: [makeStep(0), makeStep(1), makeStep(2), makeStep(3)], tokensSpent: 600, outcome: makeOutcome({ score: 0.9 }) });

  it('computes robust stats', () => {
    const stats = lengthStats([short, mid, long]);
    expect(stats.count).toBe(3);
    expect(stats.medianTokens).toBe(600);
    expect(stats.p90Tokens).toBe(6000);
    expect(stats.verboseThreshold).toBeGreaterThan(stats.meanTokens);
  });

  it('penalizes verbose outliers', () => {
    const assessed = assessLengthBias([short, mid, long], (t) => t.outcome.score);
    const longAssessment = assessed.find((a) => a.trajectory.id === 'l1')!;
    expect(longAssessment.verbose).toBe(true);
    expect(longAssessment.penalty).toBeGreaterThan(0);
    expect(assessed.find((a) => a.trajectory.id === 's1')!.penalty).toBe(0);
    expect(tokensOf(long)).toBe(6000);
  });

  it('ranks dense quality above verbose equal-quality', () => {
    const ranked = rankByDenseQuality(assessLengthBias([short, long, mid], (t) => t.outcome.score));
    expect(ranked[0]!.trajectory.id).not.toBe('l1');
    expect(denseScore(ranked[0]!)).toBeGreaterThanOrEqual(denseScore(ranked.at(-1)!));
  });
});

describe('trajectory repair', () => {
  it('detects error observations and loops', () => {
    const errSteps = [makeStep(0), makeStep(1, { observation: 'ERROR: file not found' }), makeStep(2)];
    expect(detectFailurePoint(errSteps)!.reason).toBe('error-observation');
    expect(detectFailurePoint(errSteps)!.failureIndex).toBe(1);
    const loopSteps = [makeStep(0), makeStep(1, { action: 'retry', thought: 'same' }), makeStep(2, { action: 'retry', thought: 'same' }), makeStep(3, { action: 'retry', thought: 'same' })];
    const loop = detectFailurePoint(loopSteps, { maxRepeats: 3 });
    expect(loop!.reason).toBe('repeated-action-loop');
    expect(loop!.failureIndex).toBe(1);
    expect(detectFailurePoint([makeStep(0), makeStep(1)])).toBeUndefined();
  });

  it('repairs by truncating to the clean prefix', () => {
    const t = makeTrajectory({ id: 'r1', steps: [makeStep(0), makeStep(1, { observation: 'Traceback (most recent call last)' }), makeStep(2)] });
    const outcome = repairTrajectory(t);
    expect(outcome).toBeDefined();
    expect(outcome!.repaired.steps).toHaveLength(1);
    expect(outcome!.removedSteps).toBe(2);
    expect(outcome!.marker!.reason).toBe('error-observation');
    expect(outcome!.repaired.metadata!.repairReason).toBe('error-observation');
    expect(outcome!.repaired.outcome.score).toBeCloseTo(t.outcome.score / 3, 5);
    expect(renderRepairedPrefix(outcome!.repaired)).toContain('do-step-0');
  });

  it('returns undefined when nothing is salvageable or broken', () => {
    const clean = makeTrajectory();
    expect(repairTrajectory(clean)).toBeUndefined();
    const brokenAtZero = makeTrajectory({ steps: [makeStep(0, { observation: 'FATAL: crash' })] });
    expect(repairTrajectory(brokenAtZero)).toBeUndefined();
    expect(repairTrajectory(brokenAtZero, { forceRepair: true })).toBeUndefined(); // cut=0 still unsalvageable
  });

  it('repairBatch filters and collects markers', () => {
    const good = makeTrajectory({ id: 'g1', steps: [makeStep(0), makeStep(1)], outcome: makeOutcome({ success: true, score: 0.9 }) });
    const bad = makeTrajectory({ id: 'b1', outcome: makeOutcome({ success: false, score: 0.2 }), steps: [makeStep(0), makeStep(1, { observation: 'exception thrown' })] });
    const { repaired, markers } = repairBatch([good, bad], { onlyUnsuccessful: true });
    expect(repaired).toHaveLength(1);
    expect(repaired[0]!.metadata!.repairedFrom).toBe('b1');
    expect(markers).toHaveLength(1);
  });
});

describe('programmatic verifiers', () => {
  const task = makeTask({ id: 't1', description: 'Compute 2+2', expected: '4' });

  const trajWithOutput = (output: string, overrides = {}) => makeTrajectory({
    taskId: 't1',
    steps: [makeStep(0), makeStep(1, { action: 'finish', observation: output })],
    ...overrides,
  });

  it('exact match normalizes whitespace', async () => {
    const v = new ExactMatchVerifier();
    expect((await v.verify(task, trajWithOutput('4'))).pass).toBe(true);
    expect((await v.verify(task, trajWithOutput(' 4 \n'))).pass).toBe(true);
    expect((await v.verify(task, trajWithOutput('5'))).pass).toBe(false);
    expect((await v.verify(makeTask({ expected: undefined }), trajWithOutput('4'))).reason).toBe('no-expected');
  });

  it('contains verifier is case-insensitive by default', async () => {
    const v = new ContainsVerifier();
    expect((await v.verify({ ...task, expected: 'PRIME' }, trajWithOutput('The largest PRIME is 7'))).pass).toBe(true);
    expect((await v.verify({ ...task, expected: 'PRIME' }, trajWithOutput('nope'))).pass).toBe(false);
  });

  it('json shape verifier parses fenced JSON and checks keys', async () => {
    const v = new JsonShapeVerifier(['answer', 'steps']);
    expect((await v.verify(task, trajWithOutput('```json\n{"answer": "4", "steps": ["add"]}\n```'))).pass).toBe(true);
    const missing = await v.verify(task, trajWithOutput('{"answer": "4"}'));
    expect(missing.pass).toBe(false);
    expect(missing.reason).toContain('missing-keys:steps');
    expect((await v.verify(task, trajWithOutput('not json at all'))).reason).toBe('not-json');
    expect((await v.verify(task, trajWithOutput('"just a string"'))).reason).toBe('not-object');
  });

  it('format verifier enforces steps/thoughts/tokens', async () => {
    const strict = new TrajectoryFormatVerifier({ minSteps: 3, requireThought: true, maxTokensPerStep: 1000 });
    const bad = await strict.verify(task, makeTrajectory({ steps: [makeStep(0, { thought: '' })] }));
    expect(bad.pass).toBe(false);
    expect(bad.reason).toContain('too-few-steps');
    expect(bad.reason).toContain('missing-thought');
    const exploding = new TrajectoryFormatVerifier({ maxTokensPerStep: 10 });
    expect((await exploding.verify(task, makeTrajectory({ steps: [makeStep(0, { tokensIn: 5000 })] }))).reason).toContain('token-explosion');
    const lenient = new TrajectoryFormatVerifier({});
    expect((await lenient.verify(task, makeTrajectory())).pass).toBe(true);
  });

  it('finalOutput and verifier set wiring', async () => {
    expect(finalOutput(trajWithOutput('x'))).toBe('x');
    const suite = programmaticVerifierSet({ minSteps: 2 });
    expect(suite.map((s) => s.name)).toEqual(['format', 'json-shape', 'contains']);
    const results = await Promise.all(suite.map((s) => s.verifier.verify(task, trajWithOutput('4'))));
    expect(results.filter((r) => r.pass)).toHaveLength(2); // json fails on plain "4"
  });
});

describe('difficulty estimator', () => {
  it('seeds from labels and updates Elo on outcomes', () => {
    const est = new DifficultyEstimator();
    est.seedFromTasks([makeTask({ id: 'a', difficulty: 'easy' }), makeTask({ id: 'b', difficulty: 'hard' })]);
    expect(est.get('a')!.rating).toBe(900);
    expect(est.get('b')!.rating).toBe(1100);

    const up = est.recordOutcome('a', true);
    expect(up.updated).toBeGreaterThan(up.previous);
    const down = est.recordOutcome('b', false);
    expect(down.updated).toBeLessThan(down.previous);
    expect(est.get('a')!.attempts).toBe(1);
    expect(est.get('a')!.successes).toBe(1);
    expect(est.get('a')!.rating).toBeGreaterThan(900);
    expect(est.get('b')!.rating).toBeLessThan(1100);
    expect(est.bandOf('b')).toBe('hard');
  });

  it('shrinks K with attempts and builds frontier batches', () => {
    const est = new DifficultyEstimator({ kFactor: 40 });
    const first = est.recordOutcome('x', true);
    const second = est.recordOutcome('x', true);
    expect(Math.abs(second.updated - second.previous)).toBeLessThan(Math.abs(first.updated - first.previous));
    est.seedFromTasks([
      makeTask({ id: 'near', difficulty: 'medium' }),
      makeTask({ id: 'far', difficulty: 'easy' }),
      makeTask({ id: 'unseen', difficulty: 'hard' }),
    ]);
    const batch = est.frontierBatch([makeTask({ id: 'near' }), makeTask({ id: 'far' }), makeTask({ id: 'unseen' })], 3);
    expect(batch).toHaveLength(3);
    const s = est.summary();
    expect(s.rated).toBeGreaterThanOrEqual(3);
    expect(s.stdRating).toBeGreaterThanOrEqual(0);
  });

  it('all() sorts by rating desc', () => {
    const est = new DifficultyEstimator();
    est.recordOutcome('a', true);
    est.recordOutcome('b', false);
    const all = est.all();
    expect(all[0]!.rating).toBeGreaterThanOrEqual(all.at(-1)!.rating);
  });
});

describe('trajectory stores', () => {
  const t1 = makeTrajectory({ id: 's1', taskId: 't1', outcome: makeOutcome({ success: true, score: 0.9, qualityScore: 0.8 }), metadata: { domain: 'coding' } });
  const t2 = makeTrajectory({ id: 's2', taskId: 't2', outcome: makeOutcome({ success: false, score: 0.2, qualityScore: 0.1 }), metadata: { domain: 'research' } });
  const t3 = makeTrajectory({ id: 's3', taskId: 't1', outcome: makeOutcome({ success: true, score: 0.5, qualityScore: 0.4 }) });

  it('memory store queries by task/domain/quality', () => {
    const store = new MemoryTrajectoryStore();
    store.appendMany([t1, t2, t3]);
    expect(store.count()).toBe(3);
    expect(store.query({ taskId: 't1' }).map((t) => t.id)).toEqual(['s1', 's3']);
    expect(store.query({ successfulOnly: true })).toHaveLength(2);
    expect(store.query({ minScore: 0.6 }).map((t) => t.id)).toEqual(['s1']);
    expect(store.query({ domain: 'research' }).map((t) => t.id)).toEqual(['s2']);
    expect(store.query({ limit: 1 })).toHaveLength(1);
    expect(matchesTrajectoryQuery(t1, { taskId: 't1', successfulOnly: true })).toBe(true);
    expect(matchesTrajectoryQuery(t2, { successfulOnly: true })).toBe(false);
    expect(store.corpusHash()).toBe(store.corpusHash());
  });

  it('jsonl store persists across reopen', () => {
    const dir = mkdtempSync(join(tmpdir(), 'l3-store-'));
    const path = join(dir, 'trajectories.jsonl');
    const store = new JsonlTrajectoryStore(path);
    store.append(t1);
    store.appendMany([t2, t3]);
    expect(store.count()).toBe(3);
    const reopened = new JsonlTrajectoryStore(path);
    expect(reopened.count()).toBe(3);
    expect(reopened.query({ minQuality: 0.5 }).map((t) => t.id)).toEqual(['s1']);
    expect(reopened.corpusHash()).toBe(store.corpusHash());
    expect(new JsonlTrajectoryStore(join(dir, 'missing.jsonl')).count()).toBe(0);
  });
});
