// Distillation quality tests: dataset splitting, validation, curriculum
// ordering, pack building, preference filtering, bundles, DPO config math.

import { describe, it, expect } from 'vitest';
import { stratifiedSplit, splitSft, splitDpo, auditLeakage } from '../../src/l3/distill/dataset-splitter.js';
import { validateSftDataset, validateDpoDataset, nearDuplicatePrompts } from '../../src/l3/distill/dataset-validation.js';
import { scoreDifficulty, orderCurriculum, bucketedCurriculum, shuffledCurriculum } from '../../src/l3/distill/curriculum-order.js';
import { buildPacks, packReport, splitOversized, exampleCost } from '../../src/l3/distill/pack-builder.js';
import { filterPreferenceQuality, dedupeByPrompt } from '../../src/l3/distill/preference-quality.js';
import { assembleBundle, persistBundle, verifyBundle, bundleSummary, nextBundleVersion } from '../../src/l3/distill/export-bundle.js';
import { resolveDpoConfig, validateDpoConfig, dpoPairLoss, implicitReward, estimateTrainingSteps, dpoConfigMetadata, PAPER_ALIGNED_DPO_DEFAULTS } from '../../src/l3/distill/dpo-config.js';
import type { SftExample, DpoPair } from '../../src/l3/types.js';

function sftExample(overrides: Partial<SftExample> & { taskId?: string } = {}): SftExample {
  const { taskId, ...rest } = overrides;
  return {
    prompt: rest.prompt ?? `Task: ${taskId ?? 't1'} — solve it fully and carefully.`,
    completion: rest.completion ?? 'A thorough solution with steps and a final answer.',
    system: rest.system,
    metadata: { taskId: taskId ?? 't1', ...(rest.metadata ?? {}) },
  };
}

function dpoPair(overrides: Partial<DpoPair> = {}): DpoPair {
  return {
    prompt: overrides.prompt ?? 'Task: solve this problem.',
    chosen: overrides.chosen ?? 'Correct detailed answer.',
    rejected: overrides.rejected ?? 'Wrong answer.',
    margin: overrides.margin ?? 0.5,
    taskId: overrides.taskId ?? 't1',
    metadata: overrides.metadata ?? {},
  };
}

describe('dataset splitting', () => {
  const items = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'].map((id) => sftExample({ taskId: `task_${id}` }));

  it('splits deterministically with no leakage', () => {
    const s1 = stratifiedSplit(items, { validationFraction: 0.3, seed: 7 });
    const s2 = stratifiedSplit(items, { validationFraction: 0.3, seed: 7 });
    expect(s1.train).toHaveLength(s2.train.length);
    expect(s1.validation).toHaveLength(s2.validation.length);
    expect(s1.train.length + s1.validation.length).toBe(items.length);
    expect(auditLeakage(s1)).toHaveLength(0);
  });

  it('validation fraction bounds and errors', () => {
    expect(() => stratifiedSplit(items, { validationFraction: 0.8 })).toThrow(/validationFraction/);
    const s = stratifiedSplit(items, { validationFraction: 0, seed: 1 });
    expect(s.validation).toHaveLength(0);
  });

  it('splitSft and splitDpo route through taskId strata', () => {
    const sftSplit = splitSft(items, { validationFraction: 0.2, seed: 3 });
    expect(sftSplit.validation.every((e) => typeof e.metadata.taskId === 'string')).toBe(true);
    const pairs = ['x', 'y', 'z', 'w'].map((id) => dpoPair({ taskId: `t_${id}` }));
    const dpoSplit = splitDpo(pairs, { validationFraction: 0.5, seed: 2 });
    expect(dpoSplit.train.length + dpoSplit.validation.length).toBe(4);
    expect(auditLeakage(dpoSplit)).toHaveLength(0);
  });
});

describe('dataset validation', () => {
  it('flags schema failures, degenerate pairs, and near-dup prompts', () => {
    const bad = validateSftDataset([
      sftExample(),
      sftExample({ completion: '   ' }),
      sftExample({ prompt: 'same', completion: 'same' }),
      sftExample({ prompt: 'Identical prompt text about prime numbers and sums', completion: 'one answer' }),
      sftExample({ prompt: 'Identical prompt text about prime numbers and sums', completion: 'two answer' }),
    ]);
    expect(bad.errors).toBeGreaterThan(0);
    expect(bad.issues.some((i) => i.kind === 'empty')).toBe(true);
    expect(bad.issues.some((i) => i.kind === 'degenerate')).toBe(true);
    expect(bad.issues.some((i) => i.kind === 'duplicate')).toBe(true);
    expect(bad.passed).toBe(false);
    expect(bad.stats.meanPromptChars).toBeGreaterThan(0);
  });

  it('passes clean datasets', () => {
    const good = validateSftDataset([sftExample(), sftExample({ prompt: 'A different question entirely about boats', completion: 'boats answer' })]);
    expect(good.errors).toBe(0);
    expect(good.passed).toBe(true);
  });

  it('validates DPO pairs including length bias', () => {
    const long = 'y'.repeat(3000);
    const report = validateDpoDataset([
      dpoPair(),
      dpoPair({ chosen: 'same', rejected: 'same' }),
      dpoPair({ margin: -0.1 }),
      dpoPair({ chosen: long, rejected: 'short' }),
    ]);
    expect(report.issues.some((i) => i.message.includes('chosen equals rejected'))).toBe(true);
    expect(report.issues.some((i) => i.message.includes('non-positive margin'))).toBe(true);
    expect(report.issues.some((i) => i.message.includes('length bias'))).toBe(true);
    expect(report.kind).toBe('dpo');
  });

  it('nearDuplicatePrompts finds exact and near matches', () => {
    const dupes = nearDuplicatePrompts(['the quick brown fox jumps over the lazy dog', 'the quick brown fox jumps over the lazy dog', 'completely different content here about boats'], 3, 0.8);
    expect(dupes).toHaveLength(1);
    expect(dupes[0]!.sim).toBeGreaterThan(0.99);
  });
});

describe('curriculum ordering', () => {
  const examples = [
    sftExample({ taskId: 'tiny', completion: 'short', metadata: { steps: 1, tokens: 100 } }),
    sftExample({ taskId: 'huge', completion: 'x'.repeat(6000), metadata: { steps: 20, tokens: 8000 } }),
    sftExample({ taskId: 'mid', completion: 'medium length answer here', metadata: { steps: 6, tokens: 2000 } }),
  ];

  it('scores difficulty monotonically by complexity', () => {
    const scores = examples.map((e) => scoreDifficulty(e));
    expect(scores[0]).toBeLessThan(scores[2]);
    expect(scores[2]).toBeLessThan(scores[1]);
  });

  it('orders easy-to-hard and hard-to-easy', () => {
    const e2h = orderCurriculum(examples, 'easy-to-hard');
    expect(e2h[0]!.metadata.taskId).toBe('tiny');
    expect(e2h.at(-1)!.metadata.taskId).toBe('huge');
    const h2e = orderCurriculum(examples, 'hard-to-easy');
    expect(h2e[0]!.metadata.taskId).toBe('huge');
  });

  it('interleaves extremes and buckets similar difficulty', () => {
    const inter = orderCurriculum(examples, 'interleaved');
    expect(inter).toHaveLength(3);
    const buckets = bucketedCurriculum(examples, 2);
    expect(buckets).toHaveLength(2);
    expect(scoreDifficulty(buckets[0]![0])).toBeLessThanOrEqual(scoreDifficulty(buckets[1]![0]));
  });

  it('shuffled curriculum keeps difficulty trend but perturbs locally', () => {
    const shuffled = shuffledCurriculum(examples, 'easy-to-hard', 0.5, 99);
    expect(shuffled).toHaveLength(3);
    const deterministic = shuffledCurriculum(examples, 'easy-to-hard', 0.5, 99);
    expect(shuffled).toEqual(deterministic);
  });
});

describe('pack building', () => {
  const examples = Array.from({ length: 10 }, (_, i) =>
    sftExample({ taskId: `t${i}`, completion: `answer ${i} ${'text '.repeat(30)}` }));

  it('packs within capacity with checksums', () => {
    const packs = buildPacks(examples, { packTokenCapacity: 400 });
    expect(packs.length).toBeGreaterThan(1);
    for (const p of packs) {
      expect(p.fillRatio).toBeLessThanOrEqual(1.01);
      expect(p.sha256).toHaveLength(64);
    }
    const rep = packReport(packs, 400);
    expect(rep.meanFill).toBeGreaterThan(0.3);
    expect(rep.oversized).toBe(0);
  });

  it('rejects invalid capacity and splits oversized packs', () => {
    expect(() => buildPacks(examples, { packTokenCapacity: 0 })).toThrow(/positive/);
    const oversized = buildPacks(examples, { packTokenCapacity: 50_000 })[0]!;
    const chunks = splitOversized(oversized, 200);
    expect(chunks.length).toBeGreaterThan(1);
    // Every chunk reports its OWN token count and stays within capacity.
    for (const c of chunks) {
      const expected = c.examples.reduce((s, e) => s + exampleCost(e), 0);
      expect(c.tokens).toBe(expected);
      expect(c.tokens).toBeLessThanOrEqual(200);
    }
    expect(splitOversized(oversized, 100_000)).toHaveLength(1);
  });

  it('exampleCost is monotone in content size', () => {
    const small = exampleCost(sftExample({ completion: 'a' }));
    const big = exampleCost(sftExample({ completion: 'a'.repeat(1000) }));
    expect(big).toBeGreaterThan(small);
  });
});

describe('preference quality filter', () => {
  const pairs = [
    dpoPair({ taskId: 'a', margin: 0.9, prompt: 'p1' }),
    dpoPair({ taskId: 'b', margin: 0.8, prompt: 'p2' }),
    dpoPair({ taskId: 'c', margin: 0.3, prompt: 'p3' }),
    dpoPair({ taskId: 'd', margin: 0.05, prompt: 'p4' }),
    dpoPair({ taskId: 'e', margin: 0.6, prompt: 'p5', chosen: 'x'.repeat(1000), rejected: 'y' }),
    dpoPair({ taskId: 'f', margin: 0.7, prompt: 'p6', chosen: 'same', rejected: 'same' }),
  ];

  it('drops weak, biased, degenerate pairs', () => {
    const res = filterPreferenceQuality(pairs, { minMargin: 0.2, marginPercentile: 0, lengthBiasRatio: 4 });
    expect(res.kept.map((p) => p.taskId).sort()).toEqual(['a', 'b', 'c']);
    expect(res.dropped.some((d) => d.reason.startsWith('margin-below-floor'))).toBe(true);
    expect(res.dropped.some((d) => d.reason === 'length-bias')).toBe(true);
    expect(res.dropped.some((d) => d.reason === 'identical-completions')).toBe(true);
    expect(res.stats.meanMargin).toBeGreaterThan(0.3);
    expect(res.stats.medianMargin).toBeGreaterThan(0);
  });

  it('applies percentile floors, count caps and token budgets', () => {
    const pct = filterPreferenceQuality(pairs.slice(0, 4), { minMargin: 0, marginPercentile: 25 });
    expect(pct.kept.length).toBeLessThan(4);
    const capped = filterPreferenceQuality(pairs.slice(0, 4), { minMargin: 0, marginPercentile: 0, maxPairs: 2 });
    expect(capped.kept).toHaveLength(2);
    expect(capped.dropped.some((d) => d.reason === 'over-count-cap')).toBe(true);
    const budgeted = filterPreferenceQuality(pairs.slice(0, 4), { minMargin: 0, marginPercentile: 0, tokenBudget: 10 });
    expect(budgeted.kept.length).toBeLessThan(4);
    expect(budgeted.dropped.some((d) => d.reason === 'over-token-budget')).toBe(true);
  });

  it('dedupes by prompt keeping highest margin', () => {
    const deduped = dedupeByPrompt([dpoPair({ margin: 0.2, prompt: 'same' }), dpoPair({ margin: 0.8, prompt: 'same' }), dpoPair({ prompt: 'other' })]);
    expect(deduped).toHaveLength(2);
    expect(deduped.find((p) => p.prompt === 'same')!.margin).toBe(0.8);
  });
});

describe('export bundles', () => {
  it('assembles and persists with verifiable manifests', () => {
    const bundle = assembleBundle('v1', [sftExample()], [dpoPair()], [], {});
    expect(bundle.valid).toBe(true);
    expect(bundle.validations.sft.count).toBe(1);
    const { record, store } = persistBundle(bundle);
    expect(record.manifests).toHaveLength(3);
    const verifications = verifyBundle(record, store);
    expect(verifications.every((v) => v.valid)).toBe(true);
    expect(bundleSummary(bundle)).toContain('valid=true');
    // tamper check: verify a bogus record fails
    const fake = verifyBundle({ ...record, manifests: [{ ...record.manifests[0]!, sha256: 'deadbeef' }] }, store);
    expect(fake[0]!.valid).toBe(false);
  });

  it('marks invalid bundles and versions monotonically', () => {
    const bad = assembleBundle('v2', [sftExample({ completion: '   ' })], [], []);
    expect(bad.valid).toBe(false);
    const v1 = nextBundleVersion(1);
    const v2 = nextBundleVersion(1);
    expect(v1).not.toBe(v2);
    expect(v1.startsWith('bundle_v001')).toBe(true);
  });
});

describe('DPO config', () => {
  it('defaults are valid and overrides are validated', () => {
    expect(validateDpoConfig(PAPER_ALIGNED_DPO_DEFAULTS)).toHaveLength(0);
    const resolved = resolveDpoConfig({ beta: 0.2, epochs: 2 });
    expect(resolved.beta).toBe(0.2);
    expect(() => resolveDpoConfig({ beta: 0 })).toThrow(/beta/);
    expect(() => resolveDpoConfig({ learningRate: 0.5 })).toThrow(/learningRate/);
    expect(() => resolveDpoConfig({ labelSmoothing: 0.9 })).toThrow(/labelSmoothing/);
    expect(() => resolveDpoConfig({ epochs: 9 })).toThrow(/epochs/);
  });

  it('loss and implicit reward math behaves', () => {
    // chosen strongly preferred → low loss
    const lowLoss = dpoPairLoss(-1, -5, -2, -2, 0.1);
    const highLoss = dpoPairLoss(-5, -1, -2, -2, 0.1);
    expect(lowLoss).toBeLessThan(highLoss);
    expect(lowLoss).toBeGreaterThan(0);
    // cDPO smoothing lowers loss on rejected-heavy gradients
    const smoothed = dpoPairLoss(-5, -1, -2, -2, 0.1, 0.1);
    expect(smoothed).toBeLessThan(highLoss);
    expect(implicitReward(0.1, -2, -3)).toBeCloseTo(0.1);
  });

  it('estimateTrainingSteps and metadata serialization', () => {
    expect(estimateTrainingSteps(100, { ...PAPER_ALIGNED_DPO_DEFAULTS, batchSize: 32, epochs: 2 })).toBe(7);
    const meta = dpoConfigMetadata(PAPER_ALIGNED_DPO_DEFAULTS);
    expect(meta.dpoBeta).toBe(0.1);
    expect(Object.values(meta).every((v) => typeof v === 'number')).toBe(true);
  });
});
