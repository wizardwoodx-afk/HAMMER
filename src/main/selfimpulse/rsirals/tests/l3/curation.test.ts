// Spec: TrajectoryCurator — filters, verifier gates, dedupe, contrastive
// pairing, difficulty stratification, token-budget selection.

import { describe, expect, it } from 'vitest';
import { TrajectoryCurator } from '../../src/l3/curation/trajectory-curator.js';
import { checkCriteria, applyFilters, heuristicQualityScore, withHeuristicQuality, DEFAULT_FILTER_CRITERIA } from '../../src/l3/curation/filters.js';
import { buildContrastivePairs, selectPairsWithinBudget, divergenceRationale } from '../../src/l3/curation/contrastive.js';
import { stratifyByDifficulty, balancedSelect, selectWithinTokenBudget, inferDifficulty } from '../../src/l3/curation/stratify.js';
import { makeBus, makeTask, makeTrajectory, makeStep, makeOutcome, makeWinnersAndLosers, FakeVerifier } from './helpers.js';
import type { Task } from '../../src/l3/base.js';

const TASKS: Task[] = [
  makeTask({ id: 'task_1', difficulty: 'easy' }),
  makeTask({ id: 'task_2', difficulty: 'hard' }),
];

describe('curation filters', () => {
  it('rejects failing outcomes, low quality, and missing verifier pass', () => {
    const bad = makeTrajectory({ outcome: makeOutcome({ success: false, verifierPass: false, qualityScore: 0.1, score: 0.1 }) });
    const reasons = checkCriteria(bad, DEFAULT_FILTER_CRITERIA);
    expect(reasons).toContain('outcome:not-success');
    expect(reasons).toContain('verifier:fail');
    expect(reasons.some((r) => r.startsWith('quality:'))).toBe(true);
  });

  it('accepts clean winners', () => {
    const good = makeTrajectory();
    expect(checkCriteria(good, DEFAULT_FILTER_CRITERIA)).toEqual([]);
  });

  it('applyFilters rejects an unknown verifier status when no verifier can establish it', async () => {
    const t = makeTrajectory({ outcome: makeOutcome({ verifierPass: undefined }) });
    const tasks = new Map(TASKS.map((task) => [task.id, task]));
    const results = await applyFilters([t], tasks, DEFAULT_FILTER_CRITERIA);
    expect(results[0]!.passed).toBe(false);
    expect(results[0]!.reasons).toContain('verifier:unavailable');
  });

  it('enforces step and token bounds', () => {
    const oneStep = makeTrajectory({ steps: [makeStep(0)] });
    expect(checkCriteria(oneStep, { minSteps: 2 })).toContain('steps:1<2');
    const huge = makeTrajectory({ tokensSpent: 100_000 });
    expect(checkCriteria(huge, { maxTokens: 10_000 })).toContain('tokens:too-many');
  });

  it('heuristic quality backfill scores plausible trajectories in (0,1]', () => {
    const [t] = withHeuristicQuality([makeTrajectory({ outcome: makeOutcome({ qualityScore: undefined }) })]);
    const q = t.outcome.qualityScore!;
    expect(q).toBeGreaterThan(0);
    expect(q).toBeLessThanOrEqual(1);
    expect(heuristicQualityScore(makeTrajectory({ steps: [] }))).toBe(0);
  });

  it('calls the verifier only when verifierPass is unknown', async () => {
    let calls = 0;
    const verifier = new FakeVerifier(() => {
      calls++;
      return { pass: true, score: 1 };
    });
    const curator = new TrajectoryCurator(makeBus());
    const unknown = makeTrajectory({ outcome: makeOutcome({ verifierPass: undefined, qualityScore: 0.9 }) });
    const known = makeTrajectory({ id: 'known', outcome: makeOutcome({ verifierPass: true }) });
    const result = await curator.curate([unknown, known], TASKS, verifier);
    expect(calls).toBe(1); // only the unknown one was verified
    expect(result.winners.some((w) => w.id === unknown.id)).toBe(true);
  });

  it('rejects trajectories the verifier fails', async () => {
    const verifier = new FakeVerifier(() => ({ pass: false, reason: 'wrong-answer' }));
    const curator = new TrajectoryCurator(makeBus());
    const unknown = makeTrajectory({ outcome: makeOutcome({ verifierPass: undefined, qualityScore: 0.9 }) });
    const result = await curator.curate([unknown], TASKS, verifier);
    expect(result.winners).toHaveLength(0);
    expect(result.rejected[0].reasons[0]).toContain('verifier');
  });
});

describe('TrajectoryCurator.end-to-end', () => {
  it('filters + dedupes + pairs + stratifies winners and losers', async () => {
    const curator = new TrajectoryCurator(makeBus(), { dedupeThreshold: 0.85 });
    const trajectories = makeWinnersAndLosers(['task_1', 'task_2'], 2, 1);
    const result = await curator.curate(trajectories, TASKS);

    expect(result.stats.input).toBe(6);
    expect(result.stats.passedFilters).toBe(4);
    expect(result.winners.every((w) => w.outcome.success)).toBe(true);
    expect(result.pairs.length).toBeGreaterThan(0);
    expect(result.pairs.every((p) => p.margin >= 0.2)).toBe(true);
    expect(result.buckets.map((b) => b.difficulty)).toEqual(['easy', 'medium', 'hard']);
    expect(result.stats.selected).toBeGreaterThan(0);
    expect(result.stats.selected).toBeLessThanOrEqual(result.stats.deduped);
  });

  it('dedupes identical winners on the same task', async () => {
    const curator = new TrajectoryCurator(makeBus(), { dedupeThreshold: 0.8 });
    const dup = (i: number) => makeTrajectory({ id: `d${i}`, taskId: 'task_1', steps: [makeStep(0, { action: 'solve it the same way every time' }), makeStep(1, { action: 'verify the same result' })] });
    const result = await curator.curate([dup(1), dup(2), dup(3)], TASKS);
    expect(result.stats.deduped).toBe(1);
  });

  it('emits l3/curation.done with counts', async () => {
    const bus = makeBus();
    let done: { kept: number; dropped: number; pairs: number } | undefined;
    bus.on('l3/curation.done', (p) => (done = p));
    const curator = new TrajectoryCurator(bus);
    await curator.curate(makeWinnersAndLosers(['task_1'], 1, 1), TASKS);
    expect(done).toBeDefined();
    expect(done!.kept).toBeGreaterThanOrEqual(1);
    expect(done!.pairs).toBeGreaterThanOrEqual(1);
  });
});

describe('contrastive pairing', () => {
  it('pairs positive vs negative on the same task with margin', () => {
    const winners = makeWinnersAndLosers(['task_1'], 2, 0);
    const losers = makeWinnersAndLosers(['task_1'], 0, 1);
    const pairs = buildContrastivePairs(winners, losers, { minMargin: 0.3 });
    expect(pairs).toHaveLength(2);
    for (const p of pairs) {
      expect(p.taskId).toBe('task_1');
      expect(p.margin).toBeGreaterThanOrEqual(0.3);
      expect(p.rationale).toContain('margin');
      expect(p.positive.outcome.success).toBe(true);
      expect(p.negative.outcome.success).toBe(false);
    }
  });

  it('generates rationales describing the divergence', () => {
    const pos = makeTrajectory({ steps: [makeStep(0), makeStep(1, { action: 'verify-result' })] });
    const neg = makeTrajectory({ steps: [makeStep(0, { thought: '' })] });
    const r = divergenceRationale(pos, neg);
    expect(r).toContain('verify-result');
  });

  it('produces no pairs without negatives on the task', () => {
    expect(buildContrastivePairs(makeWinnersAndLosers(['task_1'], 1, 0), [])).toHaveLength(0);
  });

  it('selectPairsWithinBudget respects the token cap', () => {
    const winners = makeWinnersAndLosers(['task_1'], 2, 0);
    const losers = makeWinnersAndLosers(['task_1'], 0, 2);
    const pairs = buildContrastivePairs(winners, losers);
    const selected = selectPairsWithinBudget(pairs, 10, () => 100);
    expect(selected).toHaveLength(0);
    const selected2 = selectPairsWithinBudget(pairs, 10_000, () => 100);
    expect(selected2.length).toBe(pairs.length);
  });
});

describe('stratification + budget selection', () => {
  it('infers difficulty from metadata or cost', () => {
    expect(inferDifficulty(makeTask({ difficulty: 'hard' }), makeTrajectory())).toBe('hard');
    expect(inferDifficulty(undefined, makeTrajectory({ steps: [makeStep(0), makeStep(1)], tokensSpent: 300 }))).toBe('easy');
    expect(inferDifficulty(undefined, makeTrajectory({ steps: Array.from({ length: 20 }, (_, i) => makeStep(i)), tokensSpent: 20_000 }))).toBe('hard');
  });

  it('stratifies into three buckets', () => {
    const map = new Map(TASKS.map((t) => [t.id, t]));
    const buckets = stratifyByDifficulty(makeWinnersAndLosers(['task_1', 'task_2'], 1, 0), map);
    expect(buckets.find((b) => b.difficulty === 'easy')!.trajectories).toHaveLength(1);
    expect(buckets.find((b) => b.difficulty === 'hard')!.trajectories).toHaveLength(1);
  });

  it('balancedSelect picks highest quality per bucket', () => {
    const buckets = [
      { difficulty: 'easy' as const, trajectories: [makeTrajectory({ id: 'low', outcome: makeOutcome({ qualityScore: 0.5 }) }), makeTrajectory({ id: 'high', outcome: makeOutcome({ qualityScore: 0.95 }) })] },
      { difficulty: 'hard' as const, trajectories: [makeTrajectory({ taskId: 'task_2', id: 'h1' })] },
    ];
    const picked = balancedSelect(buckets, { maxPerBucket: 1 });
    expect(picked.map((t) => t.id)).toContain('high');
    expect(picked).toHaveLength(2);
  });

  it('selectWithinTokenBudget fills the knapsack greedily by quality/token', () => {
    const cheap = makeTrajectory({ id: 'cheap', tokensSpent: 100, outcome: makeOutcome({ qualityScore: 0.9 }) });
    const expensive = makeTrajectory({ id: 'expensive', tokensSpent: 10_000, outcome: makeOutcome({ qualityScore: 0.9 }) });
    const { selected, usedTokens } = selectWithinTokenBudget([expensive, cheap], 500);
    expect(selected.map((t) => t.id)).toEqual(['cheap']);
    expect(usedTokens).toBe(100);
  });
});
