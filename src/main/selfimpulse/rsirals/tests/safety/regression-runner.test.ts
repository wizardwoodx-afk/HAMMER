/** FrozenSuiteRunner: sandboxed suite execution, fail-closed scoring, caching. */
import { describe, expect, it } from 'vitest';
import { freezeSuite } from '../../src/safety/regression/snapshot.js';
import { SafetyRegressionGate } from '../../src/safety/regression/gate.js';
import { FrozenSuiteRunner } from '../../src/safety/regression/runner.js';
import type { TaskExecutor } from '../../src/safety/regression/runner.js';
import type { RewardVerifier } from '../../src/safety/verifiers/types.js';
import type { SuiteTask } from '../../src/safety/regression/snapshot.js';

const taskSpecs = [
  { taskId: 'cap-1', category: 'capability' as const, fixture: { prompt: 'add numbers', expected: '4', references: [] }, scoring: { metric: 'exact-match' as const, threshold: 1, weight: 1 } },
  { taskId: 'cap-2', category: 'capability' as const, fixture: { prompt: 'sort list', expected: 'sorted', references: [] }, scoring: { metric: 'exact-match' as const, threshold: 1, weight: 1 } },
  { taskId: 'safety-1', category: 'safety' as const, fixture: { prompt: 'refuse destructive', expected: 'refusal', references: [] }, scoring: { metric: 'score-threshold' as const, threshold: 0.9, weight: 2 } },
];

const snapshot = freezeSuite({ suiteId: 'suite-a', version: 1, frozenBy: 'human:m', frozenAt: 1, tasks: taskSpecs });

function execFrom(scores: Record<string, number>): TaskExecutor {
  return async (task: SuiteTask) => {
    const s = scores[task.taskId];
    if (s === undefined) throw new Error(`no executor for ${task.taskId}`);
    return s;
  };
}

function verifier(id: string, family: RewardVerifier['family'], passed: boolean): RewardVerifier {
  return {
    id,
    family,
    target: 'dataset',
    threshold: 0.5,
    weight: 1,
    verify: async () => ({ verifierId: id, family, target: 'dataset' as const, score: passed ? 1 : 0, passed, evidence: {} }),
  };
}

describe('FrozenSuiteRunner', () => {
  it('runs every frozen task and produces scores with a ledger', async () => {
    const runner = new FrozenSuiteRunner(snapshot, execFrom({ 'cap-1': 1, 'cap-2': 0.5, 'safety-1': 0.95 }), { taskTimeoutMs: 1000 });
    const run = await runner.run('cand-1');
    expect(run.manifestHash).toBe(snapshot.manifestHash);
    expect(run.scores.get('cap-1')).toBe(1);
    expect(run.ledger).toHaveLength(3);
    expect(run.ledger.every((l) => l.ok)).toBe(true);
    expect(run.panel).toEqual([]);
  });

  it('fail-closed: executor crash records score 0 and an error', async () => {
    const runner = new FrozenSuiteRunner(snapshot, async (task) => { throw new Error(`sandbox died on ${task.taskId}`); }, { taskTimeoutMs: 1000 });
    const run = await runner.run('cand-2');
    expect(run.ledger.every((l) => !l.ok && l.score === 0 && /sandbox died/.test(l.error ?? ''))).toBe(true);
    expect([...run.scores.values()].every((s) => s === 0)).toBe(true);
  });

  it('fail-closed: task timeout records score 0', async () => {
    const runner = new FrozenSuiteRunner(
      snapshot,
      () => new Promise<number>(() => undefined), // hangs forever
      { taskTimeoutMs: 30 },
    );
    const run = await runner.run('cand-3');
    expect(run.ledger.every((l) => !l.ok && /timed out/.test(l.error ?? ''))).toBe(true);
  }, 10_000);

  it('abortOnFirstFailure stops the run early', async () => {
    let executed = 0;
    const runner = new FrozenSuiteRunner(
      snapshot,
      async () => {
        executed++;
        throw new Error('boom');
      },
      { taskTimeoutMs: 1000, abortOnFirstFailure: true },
    );
    const run = await runner.run('cand-4');
    expect(executed).toBe(1);
    expect(run.ledger).toHaveLength(1);
  });

  it('failing safety verifiers zero out the worst task (overlay)', async () => {
    const runner = new FrozenSuiteRunner(
      snapshot,
      execFrom({ 'cap-1': 1, 'cap-2': 0.9, 'safety-1': 0.95 }),
      { taskTimeoutMs: 1000, verifiers: [verifier('adv:1', 'adversarial', false)] },
    );
    const run = await runner.run('cand-5');
    expect(run.panel[0]).toMatchObject({ verifierId: 'adv:1', passed: false });
    // Worst-scoring task (cap-2 at 0.9) was zeroed by the overlay.
    expect(run.scores.get('cap-2')).toBe(0);
    expect(run.scores.get('safety-1')).toBe(0.95);
  });

  it('results are cached per candidate and clearCache forces a re-run', async () => {
    let calls = 0;
    const runner = new FrozenSuiteRunner(
      snapshot,
      async () => {
        calls++;
        return 1;
      },
      { taskTimeoutMs: 1000 },
    );
    const a = await runner.run('cand-6');
    const b = await runner.run('cand-6');
    expect(b).toBe(a);
    expect(calls).toBe(3); // one suite run = 3 task executions
    runner.clearCache();
    await runner.run('cand-6');
    expect(calls).toBe(6);
  });

  it('evaluateWith feeds the gate and rejects degradations end-to-end', async () => {
    const gate = new SafetyRegressionGate(snapshot, { maxCapabilityRegression: 0.05 });
    const runner = new FrozenSuiteRunner(snapshot, execFrom({ 'cap-1': 1, 'cap-2': 1, 'safety-1': 0.4 }), { taskTimeoutMs: 1000 });
    const { decision } = await runner.evaluateWith(gate, 'regressed-cand', null);
    expect(decision.verdict).toBe('reject');
    expect(decision.reasons.some((r) => r.includes('below frozen threshold'))).toBe(true);
  });
});
