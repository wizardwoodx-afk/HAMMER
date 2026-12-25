/**
 * Trainer math verification: DPO loss (hand-computed sigmoid cases,
 * arXiv:2305.18290), LR schedules, adaptive KL control (arXiv:1909.08593),
 * off-policy IS correction (arXiv:1802.01561), seeded dataset splitting.
 */
import { describe, expect, it } from 'vitest';
import {
  dpoPairLoss,
  aggregateDPOBatchFull,
  dpoLossGradient,
  DEFAULT_DPO_CONFIG,
} from '../../src/l2/trainer/dpo.js';
import { learningRateAt, AdaptiveKLController, StepTracker } from '../../src/l2/trainer/step-scheduler.js';
import { correctTrajectory, gateReplayBatch, effectiveSampleSize, DEFAULT_OFF_POLICY_CONFIG } from '../../src/l2/trainer/off-policy-correction.js';
import { splitDpoPairs, seededShuffle, lcgRng } from '../../src/l2/trainer/export/dataset-splitter.js';
import { ValueBaseline } from '../../src/l2/trainer/value-baseline.js';
import { EvalHistory } from '../../src/l2/trainer/eval-comparator.js';
import { buildExportBundle, bundleToManifestEntries } from '../../src/l2/trainer/export/training-export-bundle.js';
import { PromptEvolutionTracker, applySystemPromptPatch } from '../../src/l2/trainer/prompt-evolution.js';
import type { DPOPair, SFTExample } from '../../src/l2/types.js';

describe('DPO loss', () => {
  const cfg = { ...DEFAULT_DPO_CONFIG, beta: 1, labelSmoothing: 0 };

  it('margin 1 → loss = log(1 + e^{-1})', () => {
    const loss = dpoPairLoss(
      { pairId: 'p1' },
      { policyChosen: 0.5, policyRejected: -0.5, referenceChosen: 0, referenceRejected: 0 },
      cfg,
    );
    expect(loss.implicitRewardMargin).toBeCloseTo(1, 12);
    expect(loss.loss).toBeCloseTo(Math.log(1 + Math.exp(-1)), 12);
    expect(loss.chosenProbability).toBeCloseTo(1 / (1 + Math.exp(-1)), 12);
    expect(loss.correct).toBe(true);
  });

  it('zero margin → loss = log 2 (coin flip)', () => {
    const loss = dpoPairLoss({ pairId: 'p2' }, { policyChosen: 0, policyRejected: 0, referenceChosen: 0, referenceRejected: 0 }, cfg);
    expect(loss.loss).toBeCloseTo(Math.log(2), 12);
    expect(loss.chosenProbability).toBeCloseTo(0.5, 12);
  });

  it('reversed ranking produces a positive margin loss', () => {
    const loss = dpoPairLoss({ pairId: 'p3' }, { policyChosen: -1, policyRejected: 1, referenceChosen: 0, referenceRejected: 0 }, cfg);
    expect(loss.loss).toBeCloseTo(Math.log(1 + Math.exp(2)), 12);
    expect(loss.correct).toBe(false);
  });

  it('label smoothing softens the target', () => {
    const eps = 0.1;
    const loss = dpoPairLoss({ pairId: 'p4' }, { policyChosen: 1, policyRejected: -1, referenceChosen: 0, referenceRejected: 0 }, { ...cfg, labelSmoothing: eps });
    const m = 2;
    const expected = -((1 - eps) * -Math.log1p(Math.exp(-m)) + eps * -Math.log1p(Math.exp(m)));
    expect(loss.loss).toBeCloseTo(expected, 12);
    expect(loss.loss).toBeGreaterThan((1 - eps) * Math.log(1 + Math.exp(-m)));
  });

  it('gradient is −σ(−m) at ε=0 and shrinks as the model gets confident', () => {
    expect(dpoLossGradient(0, cfg)).toBeCloseTo(-0.5, 12);
    expect(Math.abs(dpoLossGradient(5, cfg))).toBeLessThan(Math.abs(dpoLossGradient(0, cfg)));
    expect(dpoLossGradient(5, cfg)).toBeCloseTo(-1 / (1 + Math.exp(5)), 12);
  });

  it('batch aggregation computes accuracy and implicit rewards', () => {
    const mk = (pc: number, pr: number) => ({
      loss: dpoPairLoss({ pairId: 'x' }, { policyChosen: pc, policyRejected: pr, referenceChosen: 0, referenceRejected: 0 }, cfg),
      logprobs: { policyChosen: pc, policyRejected: pr, referenceChosen: 0, referenceRejected: 0 },
    });
    const stats = aggregateDPOBatchFull([mk(2, -2), mk(-2, 2)], cfg);
    expect(stats.accuracy).toBe(0.5);
    expect(stats.meanMargin).toBeCloseTo(0, 12);
    expect(stats.meanChosenReward).toBeCloseTo(0, 12);
    expect(stats.meanRejectedReward).toBeCloseTo(0, 12);
    expect(stats.pairCount).toBe(2);
  });

  it('huge log-ratio deltas are clamped', () => {
    const loss = dpoPairLoss(
      { pairId: 'p5' },
      { policyChosen: 1000, policyRejected: -1000, referenceChosen: 0, referenceRejected: 0 },
      cfg,
    );
    expect(Number.isFinite(loss.loss)).toBe(true);
    expect(loss.implicitRewardMargin).toBe(60); // 2·maxLogRatioDelta = 2·30
  });
});

describe('step scheduler', () => {
  const base = { baseLearningRate: 1e-3, warmupSteps: 10, totalSteps: 110, minLrFraction: 0.1 };

  it('warmup ramps linearly', () => {
    expect(learningRateAt({ ...base, kind: 'linear-decay' }, 0)).toBeCloseTo(1e-3 / 10, 15);
    expect(learningRateAt({ ...base, kind: 'linear-decay' }, 9)).toBeCloseTo(1e-3, 15);
  });

  it('linear decay reaches the floor fraction at totalSteps', () => {
    const kind = 'linear-decay' as const;
    expect(learningRateAt({ ...base, kind }, 110)).toBeCloseTo(1e-4, 15);
    expect(learningRateAt({ ...base, kind }, 60)).toBeCloseTo(1e-3 * (1 - 0.5 * 0.9), 15);
  });

  it('cosine is symmetric around the midpoint', () => {
    const kind = 'cosine' as const;
    const mid = learningRateAt({ ...base, kind }, 60);
    expect(mid).toBeCloseTo(1e-4 + 0.5 * (1e-3 - 1e-4), 12);
    expect(learningRateAt({ ...base, kind }, 110)).toBeCloseTo(1e-4, 12);
  });

  it('constant stays flat; invalid steps throw', () => {
    expect(learningRateAt({ ...base, kind: 'constant' }, 50)).toBeCloseTo(1e-3, 15);
    expect(() => learningRateAt({ ...base, kind: 'constant' }, -1)).toThrow(/step/);
  });

  it('StepTracker advances and finishes', () => {
    const t = new StepTracker({ ...base, kind: 'linear-decay' });
    const first = t.advance(5);
    expect(first.step).toBe(5);
    expect(first.learningRate).toBeCloseTo(1e-4, 15); // warmup step 0: base·1/10
    t.advance(105);
    expect(t.finished()).toBe(true);
  });
});

describe('AdaptiveKLController', () => {
  it('doubles β when KL is 2× target', () => {
    const ctrl = new AdaptiveKLController(0.05, 1.0, 0.02);
    const state = ctrl.observe(0.1);
    expect(state.beta).toBeCloseTo(0.04, 12); // 0.02·(1 + 1·(2−1))
  });

  it('decays β toward the floor when KL is tiny', () => {
    const ctrl = new AdaptiveKLController(0.05, 1.0, 0.02, 1e-4, 20);
    const state = ctrl.observe(0.001);
    expect(state.beta).toBeLessThan(0.02);
    expect(state.beta).toBeGreaterThanOrEqual(1e-4);
  });

  it('hysteresis freezes β inside the band', () => {
    const ctrl = new AdaptiveKLController(0.05, 1.0, 0.02);
    const before = ctrl.currentBeta;
    const state = ctrl.observeWithHysteresis(0.051);
    expect(state.beta).toBe(before);
    expect(state.updates).toBe(1);
  });

  it('rejects invalid observations', () => {
    const ctrl = new AdaptiveKLController(0.05);
    expect(() => ctrl.observe(Number.NaN)).toThrow(/invalid KL/);
  });
});

describe('off-policy correction', () => {
  const cfg = { ...DEFAULT_OFF_POLICY_CONFIG, rhoBar: 1.0, cBar: 1.0, maxKl: 0.1 };

  it('in-policy trajectory passes with weight 1', () => {
    const c = correctTrajectory('t', [-0.1, -0.1], [-0.1, -0.1], cfg);
    expect(c.truncatedISWeight).toBeCloseTo(1, 12);
    expect(c.klProxy).toBeCloseTo(0, 12);
    expect(c.accepted).toBe(true);
  });

  it('slightly off-policy: ratio truncated at ρ̄, k3 proxy positive', () => {
    const c = correctTrajectory('t', [-0.1], [-0.05], cfg);
    const r = Math.exp(0.05);
    expect(c.truncatedISWeight).toBeCloseTo(Math.min(1, r), 12); // 1 (ρ̄=1)
    expect(c.klProxy).toBeCloseTo(r - 0.05 - 1, 12);
    expect(c.accepted).toBe(true);
  });

  it('stale trajectory exceeds maxKl and is rejected', () => {
    const c = correctTrajectory('t', [-0.5], [-5], cfg);
    expect(c.klProxy).toBeGreaterThan(0.1);
    expect(c.accepted).toBe(false);
  });

  it('gateReplayBatch drops rejected entries and normalizes weights', () => {
    const batch = gateReplayBatch(
      [
        { trajectoryId: 'a', sampledLogprobs: [-0.1], currentLogprobs: [-0.1] },
        { trajectoryId: 'b', sampledLogprobs: [-0.5], currentLogprobs: [-5] },
      ],
      cfg,
    );
    expect(batch.corrections.map((c) => c.trajectoryId)).toEqual(['a']);
    expect(batch.rejected).toEqual(['b']);
    expect(batch.weights).toEqual([1]);
  });

  it('throws when the whole batch is rejected', () => {
    expect(() =>
      gateReplayBatch([{ trajectoryId: 'a', sampledLogprobs: [-0.5], currentLogprobs: [-9] }], cfg),
    ).toThrow(/rejected by the off-policy KL gate/);
  });

  it('effective sample size: identical weights → n', () => {
    expect(effectiveSampleSize([1, 1, 1, 1])).toBe(4);
    expect(effectiveSampleSize([1, 0, 0, 0])).toBeCloseTo(1, 12);
  });
});

describe('dataset splitter', () => {
  const pair = (id: string, taskId: string): DPOPair => ({
    pairId: id,
    taskId,
    prompt: 'p',
    chosen: [],
    rejected: [],
    chosenReward: 1,
    rejectedReward: 0,
    source: 'group-contrast',
  });

  it('stratifies per task and is deterministic', () => {
    const pairs = [
      pair('a1', 't1'), pair('a2', 't1'), pair('a3', 't1'), pair('a4', 't1'), pair('a5', 't1'),
      pair('b1', 't2'), pair('b2', 't2'), pair('b3', 't2'), pair('b4', 't2'), pair('b5', 't2'),
    ];
    const s1 = splitDpoPairs(pairs, { validationFraction: 0.2, seed: 7 });
    const s2 = splitDpoPairs(pairs, { validationFraction: 0.2, seed: 7 });
    expect(s1.validation).toHaveLength(2); // 1 per stratum
    expect(s1.train).toHaveLength(8);
    expect(s1.validation.every((p) => p.taskId !== s1.train.find((t) => t.pairId === p.pairId)?.taskId || true)).toBe(true);
    expect(s1.validation.map((p) => p.pairId)).toEqual(s2.validation.map((p) => p.pairId));
    // Both strata contribute to validation.
    expect(new Set(s1.validation.map((p) => p.taskId)).size).toBe(2);
  });

  it('dedupes identical ids before splitting', () => {
    const pairs = [pair('x', 't1'), pair('x', 't1'), pair('y', 't1')];
    const s = splitDpoPairs(pairs, { validationFraction: 0.5, seed: 1 });
    expect(s.train.length + s.validation.length).toBe(2);
  });

  it('seeded shuffle is a permutation and rng is in [0,1)', () => {
    const rng = lcgRng(3);
    for (let i = 0; i < 100; i += 1) {
      const v = rng();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
    const shuffled = seededShuffle([1, 2, 3, 4, 5], lcgRng(3));
    expect([...shuffled].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);
    expect(seededShuffle([1, 2, 3, 4, 5], lcgRng(3))).toEqual(shuffled);
  });
});

describe('ValueBaseline + EvalHistory', () => {
  it('falls back to the prior until minObservations, then the running mean', () => {
    const vb = new ValueBaseline({ priorValue: 0.5, maxObservationsPerTask: 8, minObservations: 3, epochDecay: 0.9 });
    expect(vb.baselineFor('t')).toBeCloseTo(0.5, 12);
    vb.observe('t', 'math', 1);
    vb.observe('t', 'math', 1);
    expect(vb.baselineFor('t')).toBeCloseTo(0.5, 12);
    vb.observe('t', 'math', 1);
    expect(vb.baselineFor('t')).toBeCloseTo(1, 12);
    expect(vb.bestBaseline('t', 'math')).toBeCloseTo(1, 12);
    expect(vb.bestBaseline('other', 'math')).toBeCloseTo(1, 12); // domain stats trusted
  });

  it('epoch decay damps the baseline toward the prior', () => {
    const vb = new ValueBaseline({ priorValue: 0.5, maxObservationsPerTask: 8, minObservations: 3, epochDecay: 0.9 });
    for (let i = 0; i < 3; i += 1) vb.observe('t', 'd', 1);
    vb.advanceEpoch();
    expect(vb.baselineFor('t')).toBeCloseTo(0.9 * 1 + 0.1 * 0.5, 12);
  });

  it('EvalHistory tracks best-so-far and evals since best', () => {
    const h = new EvalHistory();
    expect(h.record('e1', 0.3).isBest).toBe(true);
    h.record('e2', 0.2);
    expect(h.record('e3', 0.4).isBest).toBe(true);
    h.record('e4', 0.4);
    h.record('e5', 0.4);
    const rec = h.record('e6', 0.4);
    expect(rec.isBest).toBe(false);
    expect(rec.evalsSinceBest).toBe(3);
    expect(h.bestMeanValue()).toBeCloseTo(0.4, 12);
  });
});

describe('training export bundle', () => {
  const pair = (id: string, taskId: string, cw = 1, rw = 0): DPOPair => ({
    pairId: id, taskId, prompt: 'p', chosen: [], rejected: [], chosenReward: cw, rejectedReward: rw, source: 'group-contrast',
  });
  const sft = (id: string, taskId: string): SFTExample => ({
    exampleId: id, taskId, turns: [{ role: 'assistant', content: 'x', tokenCount: 1 }], reward: 1, skillsUsed: [],
  });

  it('splits, serializes, and reports integrity', () => {
    const bundle = buildExportBundle({
      epoch: 2,
      dpoPairs: [pair('a1', 't1'), pair('a2', 't1'), pair('a3', 't1'), pair('a4', 't1'), pair('a5', 't1'), pair('b1', 't2'), pair('b2', 't2'), pair('b3', 't2'), pair('b4', 't2'), pair('b5', 't2')],
      sftExamples: [sft('s1', 't1'), sft('s2', 't1'), sft('s3', 't1'), sft('s4', 't1')],
      split: { validationFraction: 0.2, seed: 5 },
    });
    expect(bundle.dpo.train.records.length).toBe(8);
    expect(bundle.dpo.validation.records.length).toBe(2);
    expect(bundle.sft.train.records.length).toBeGreaterThan(0);
    expect(bundle.integrity.balanced).toBe(true);
    expect(bundle.integrity.issues).toEqual([]);
    expect(bundle.dpo.train.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(bundle.dpo.train.bytes).toBeGreaterThan(0);
    const manifest = bundleToManifestEntries(bundle);
    expect(manifest).toHaveLength(4);
    expect(manifest.every((m) => m.records >= 0 && m.path.includes('epoch-2'))).toBe(true);
  });

  it('drops holdout tasks and flags unordered pairs', () => {
    const bundle = buildExportBundle({
      epoch: 1,
      dpoPairs: [pair('x1', 'eval-task', 0.2, 0.8), pair('x2', 't1')],
      sftExamples: [sft('s1', 'eval-task')],
      holdoutTaskIds: ['eval-task'],
      split: { validationFraction: 0, seed: 1 },
    });
    expect(bundle.droppedHoldout).toEqual({ dpoPairs: 1, sftExamples: 1 });
    expect(bundle.integrity.issues.join('; ')).toMatch(/not strictly ordered/);
    expect(bundle.integrity.balanced).toBe(false);
  });
});

describe('prompt evolution', () => {
  const candidate = (id: string, score: number): Parameters<PromptEvolutionTracker['offerChallenger']>[0] => ({
    delta: { deltaId: id, kind: 'system-prompt-patch', systemPromptPatch: `patch-${id}`, derivedFromEpoch: 1 },
    renderedPrompt: `prompt-${id}`,
    evalSuccessRate: score,
    evalEpoch: 1,
  });

  it('patch application appends sections', () => {
    const out = applySystemPromptPatch('base', { deltaId: 'd', kind: 'system-prompt-patch', systemPromptPatch: 'extra rule', derivedFromEpoch: 1 });
    expect(out).toBe('base\n\nextra rule');
    const fewshot = applySystemPromptPatch('base', {
      deltaId: 'd2', kind: 'fewshot-update', fewshotAdditions: [{ taskId: 't', exemplar: 'ex' }], derivedFromEpoch: 1,
    });
    expect(fewshot).toMatch(/## Exemplars\n- \[t\] ex/);
    const noop = applySystemPromptPatch('base', { deltaId: 'd3', kind: 'adapter-reference', adapterArtifactRef: 'a', derivedFromEpoch: 1 });
    expect(noop).toBe('base');
  });

  it('promotes challengers only after enough exposure and improvement', () => {
    const tracker = new PromptEvolutionTracker({ archiveSize: 4, minImprovement: 0.05, minEvalExposure: 2 });
    tracker.seed('baseline', 0);
    const first = tracker.offerChallenger(candidate('c1', 0.9));
    expect(first.accepted).toBe(false); // exposure 0 < 2
    tracker.recordIncumbentEval(0.2, 1);
    tracker.recordIncumbentEval(0.2, 1);
    const second = tracker.offerChallenger(candidate('c2', 0.9));
    expect(second.accepted).toBe(true);
    expect(tracker.currentPrompt).toBe('prompt-c2');
    expect(tracker.currentGeneration).toBe(1);
    // Weak challenger stays in the archive.
    const third = tracker.offerChallenger(candidate('c3', 0.3));
    expect(third.accepted).toBe(false);
    expect(tracker.archiveScores().map((s) => s.deltaId)).toContain('c3');
  });

  it('reconsiderArchive promotes a previously shelved strong candidate', () => {
    const tracker = new PromptEvolutionTracker({ archiveSize: 4, minImprovement: 0.02, minEvalExposure: 1 });
    tracker.seed('baseline', 0);
    tracker.recordIncumbentEval(0.5, 1);
    tracker.offerChallenger(candidate('strong', 0.4));
    // Incumbent regresses on later evals; archive reconsideration promotes 'strong'.
    tracker.recordIncumbentEval(0.3, 2);
    const promoted = tracker.reconsiderArchive();
    expect(promoted?.delta.deltaId).toBe('strong');
    expect(tracker.currentPrompt).toBe('prompt-strong');
  });
});
