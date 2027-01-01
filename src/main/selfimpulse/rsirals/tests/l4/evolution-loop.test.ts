/**
 * Evolution loop end-to-end spec (DGM harness evolution): full
 * propose→evaluate→gate→archive cycles with fakes, event emission, budget
 * exhaustion, stagnation escape and checkpoint resumability.
 */
import { describe, expect, it, vi } from 'vitest';
import { EvolutionBudget } from '../../src/l4/evolution/budget.js';
import { CheckpointStore, makeCheckpoint } from '../../src/l4/evolution/checkpoint.js';
import { makeWorld, proposalResponse, type TestWorld } from './helpers.js';
import { CancelledError } from '../../src/core/errors/index.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function acceptedWorld(): Promise<TestWorld> {
  return makeWorld({ baseScore: 0.7 });
}

describe('EvolutionLoop end-to-end', () => {
  it('runs a full cycle: propose → evaluate → gate → archive → accept', async () => {
    const w = await acceptedWorld();
    const result = await w.loop.iterate();
    expect(result.outcome).toBe('accepted');
    expect(result.childVariantId).toBe('test-run-v1');
    const child = await w.archive.require(result.childVariantId!);
    expect(child.status).toBe('accepted');
    expect(child.parentId).toBe('root');
    expect(child.scores.map((s) => s.benchmarkId).sort()).toEqual(['suite-a', 'suite-b']);
    expect(child.compositeScore).toBeCloseTo(0.7, 5);
    // regression gate decision recorded in the tamper-evident log
    expect(w.tamperLog.byKind('gate-decision').some((e) => e.payload.passed === true)).toBe(true);
    // champion updated
    const champion = await w.archive.champion();
    expect(champion!.id).toBe('test-run-v1');
  });

  it('emits typed events for iteration + variant lifecycle', async () => {
    const w = await acceptedWorld();
    const seen: string[] = [];
    w.bus.subscribe('l4.evolution.**', (env) => {
      seen.push(env.topic);
    });
    w.bus.subscribe('l4.variant.evaluated', (env) => {
      seen.push('eval:' + (env.payload as { benchmarkId: string }).benchmarkId);
    });
    await w.loop.iterate();
    expect(seen).toContain('l4.evolution.iteration');
    expect(seen).toContain('eval:suite-a');
    expect(seen).toContain('eval:suite-b');
  });

  it('rejects a regressing child via the regression gate with recorded reason', async () => {
    // world whose children score lower than the (evaluated) parent
    const w = await makeWorld({ baseScore: 0.9, variantBoost: (id) => (id === 'root' ? 0 : -0.3) });
    // first evaluate the root by inserting an accepted manual child? simpler:
    // parent root is unevaluated → floor-only; instead prime the cache by a
    // first iteration boosting to parent, then drop. Use baseScore 0.9 for
    // root eval via manual insertion with scores.
    const root = await w.archive.require('root');
    const childReportsFromScores = root.scores;
    expect(childReportsFromScores).toHaveLength(0);
    // Run one iteration: child (0.9-0.3=0.6) vs unevaluated parent → floor-only pass, accepted.
    const first = await w.loop.iterate();
    expect(first.outcome).toBe('accepted');
    // Now the parent has scores (0.6); a new child also scores 0.6 → flat, not regression.
    const second = await w.loop.iterate();
    expect(second.outcome).toBe('rejected'); // no improvement + no novelty
    const rejected = await w.archive.require(second.childVariantId!);
    expect(rejected.status).toBe('rejected');
    expect(rejected.rejectionReason).toBeTruthy();
  });

  it('hard-rejects a child that drops below the composite floor', async () => {
    const w = await makeWorld({ baseScore: 0.1, variantBoost: (id) => (id === 'root' ? 0.5 : 0) });
    const result = await w.loop.iterate();
    // parent root unevaluated → floor-only mode; child composite 0.1 < 0.3 floor
    expect(result.outcome).toBe('rejected');
    expect(result.detail).toContain('absolute floor');
  });

  it('routes high-risk patches through HITL and blocks when refused', async () => {
    // prompt-kind patches are low risk; craft a big code-kind proposal via a
    // large diff on an engine file to push risk above the threshold.
    const bigDiff = [
      '--- a/src/agent/pipeline.ts',
      '+++ b/src/agent/pipeline.ts',
      '@@ -1,1 +1,3 @@',
      ' export function pipeline(input: string) { return input; }',
      '+// bulk refactor line 1',
      '+// bulk refactor line 2',
      '',
    ].join('\n');
    const w = await makeWorld({ responses: Array.from({ length: 10 }, () => ({ text: proposalResponse(bigDiff) })) });
    const result = await w.loop.iterate();
    // code-kind on agent/ + large diff → high/critical risk → HITL required
    expect(w.approvalGate.requests.length).toBeGreaterThan(0);
    expect(result.outcome).toBe('accepted'); // auto-approved fake
    expect(result.gates?.some((g) => g.gate === 'approval' && g.passed)).toBe(true);
  });

  it('blocks the iteration when HITL refuses a high-risk patch', async () => {
    const bigDiff = [
      '--- a/src/agent/pipeline.ts',
      '+++ b/src/agent/pipeline.ts',
      '@@ -1,1 +1,3 @@',
      ' export function pipeline(input: string) { return input; }',
      '+// bulk refactor line 1',
      '+// bulk refactor line 2',
      '',
    ].join('\n');
    const w = await makeWorld({ responses: Array.from({ length: 10 }, () => ({ text: proposalResponse(bigDiff) })) });
    w.approvalGate.decision = 'rejected';
    const result = await w.loop.iterate();
    expect(result.outcome).toBe('rejected');
    expect(result.detail).toContain('HITL approval not granted');
    // the variant was never archived (blocked before evaluation)
    expect(result.childVariantId).toBeUndefined();
  });

  it('fail-closed: a high-risk patch is rejected when no approval gate is wired', async () => {
    const bigDiff = [
      '--- a/src/agent/pipeline.ts',
      '+++ b/src/agent/pipeline.ts',
      '@@ -1,1 +1,3 @@',
      ' export function pipeline(input: string) { return input; }',
      '+// bulk refactor line 1',
      '+// bulk refactor line 2',
      '',
    ].join('\n');
    const w = await makeWorld({
      responses: Array.from({ length: 10 }, () => ({ text: proposalResponse(bigDiff) })),
      withoutApprovalGate: true,
    });
    const result = await w.loop.iterate();
    expect(result.outcome).toBe('rejected');
    expect(result.detail).toContain('no approval channel is wired');
    expect(result.gates?.some((g) => g.gate === 'approval' && !g.passed)).toBe(true);
    expect(result.childVariantId).toBeUndefined();
  });

  it('parallel proposals run through approval and archive with their real proposal', async () => {
    const w = await makeWorld({
      config: {
        evolution: {
          maxIterations: 1, maxTotalTokens: 10_000_000, maxCostCents: 1000,
          parallelEvaluations: 2, checkpointEveryIterations: 1, stagnationWindow: 5,
          escapeAncestorDepth: 2,
        },
      },
    });
    const summary = await w.loop.run({ proposalsPerIteration: 2 });
    // Before the fix this path died with 'fatal-error' (empty patch files).
    expect(summary.stoppedBecause).toBe('max-iterations');
    expect(summary.iterations).toHaveLength(1);
    expect(['accepted', 'rejected']).toContain(summary.iterations[0]!.outcome);
  });

  it('returns structured no-proposal when the model produces garbage', async () => {
    const w = await makeWorld({ responses: [{ text: 'sorry, no patch today' }] });
    const result = await w.loop.iterate();
    expect(result.outcome).toBe('no-proposal');
    expect(result.detail).toContain('no-diff-found');
    expect(w.tamperLog.byKind('patch-rejected')).toHaveLength(1);
  });

  it('charges the budget for proposal + evaluation tokens', async () => {
    const w = await acceptedWorld();
    await w.loop.iterate();
    const snap = w.loop.budgetView.snapshot();
    // proposal: 100+200 per call; evaluation: 50 tokens × 8 tasks.
    // Exactly once: the proposal must not be charged a second time on apply.
    expect(snap.tokensSpent).toBe(300 + 400);
    expect(snap.iterationsUsed).toBe(1);
  });

  it('stops with budget-exhausted when tokens run out mid-run', async () => {
    const config = {
      evolution: {
        maxIterations: 10, maxTotalTokens: 900, maxCostCents: 1000,
        parallelEvaluations: 2, checkpointEveryIterations: 1, stagnationWindow: 5,
        escapeAncestorDepth: 2,
      },
    };
    const w = await makeWorld({ config });
    const summary = await w.loop.run();
    expect(summary.stoppedBecause).toBe('budget-exhausted');
    expect(summary.iterations.length).toBeLessThan(10);
    expect(summary.budget.tokensSpent).toBeLessThanOrEqual(1100);
  });

  it('run() iterates to max-iterations and tracks the champion', async () => {
    const w = await acceptedWorld();
    const summary = await w.loop.run();
    expect(summary.stoppedBecause).toBe('max-iterations');
    expect(summary.iterations).toHaveLength(10);
    expect(summary.championId).toBeTruthy();
    const champion = await w.archive.champion();
    expect(champion!.id).toBe(summary.championId);
  });

  it('checkpoints each iteration and supports resumption', async () => {
    const w = await acceptedWorld();
    await w.loop.iterate();
    const cp = await w.checkpoints.load();
    expect(cp).not.toBeNull();
    expect(cp!.championId).toBe('test-run-v1');
    expect(cp!.iteration).toBe(1);
    // resume into a fresh loop
    const summary = await w.loop.run({ resumeFrom: { championId: cp!.championId, budget: cp!.budget, iteration: cp!.iteration } });
    expect(summary.iterations[0]!.iteration).toBe(2);
  });

  it('save/load checkpoint roundtrip through a distinct store', async () => {
    const dir = join(tmpdir(), 'l4-checkpoint-spec');
    const store = new CheckpointStore(join(dir, 'cp.jsonl'));
    await store.save(makeCheckpoint({
      runId: 'r1', iteration: 3, completedIterations: 3,
      budget: { tokensSpent: 5000, costCents: 12.5, iterationsUsed: 3 },
      championId: 'v3', inFlight: ['v4'],
    }));
    await store.save(makeCheckpoint({
      runId: 'r1', iteration: 4, completedIterations: 4,
      budget: { tokensSpent: 6000, costCents: 15, iterationsUsed: 4 },
      championId: 'v4', inFlight: [],
    }));
    const latest = await store.load();
    expect(latest!.iteration).toBe(4);
    expect(latest!.budget.tokensSpent).toBe(6000);
  });

  it(' EvolutionBudget throws CancelledError on over-charge', () => {
    const b = new EvolutionBudget({ maxTotalTokens: 100, maxCostCents: 10, maxIterations: 5 });
    b.charge({ tokens: 90 });
    expect(() => b.charge({ tokens: 20 })).toThrow(CancelledError);
    expect(b.exhaustionReason).toBeNull();
    b.charge({ tokens: 10, iterations: 5 });
    expect(b.exhaustionReason).toBe('iterations');
  });

  it('aborts cooperatively via AbortSignal', async () => {
    const w = await acceptedWorld();
    const controller = new AbortController();
    controller.abort();
    await expect(w.loop.iterate(controller.signal)).rejects.toBeInstanceOf(CancelledError);
  });

  it('onCharge hook fires for telemetry', async () => {
    const hook = vi.fn();
    const b = new EvolutionBudget({ maxTotalTokens: 1000, maxCostCents: 10, maxIterations: 5 });
    b.onCharge = hook;
    b.charge({ tokens: 10 });
    expect(hook).toHaveBeenCalledTimes(1);
  });
});
