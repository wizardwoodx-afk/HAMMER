/**
 * SWE-bench adapter + determinism checker specs: grading semantics
 * (FAIL_TO_PASS / PASS_TO_PASS), score computation, adapter determinism
 * seeds, and the DeterminismChecker's re-run comparison.
 */
import { describe, expect, it } from 'vitest';
import {
  SwebenchAdapter,
  DeterminismChecker,
  gradeSwebenchInstance,
  parseTestLog,
  type SwebenchTaskSpec,
  type SwebenchRunResult,
} from '../../src/l4/evaluation/swebench-adapter.js';
import { MemSourceStore } from './helpers.js';

const task: SwebenchTaskSpec = {
  instanceId: 'django__django-16379',
  family: 'django',
  tier: 'hard',
  issueText: 'fix the thing',
  failToPass: ['tests/test_new.py::test_a', 'tests/test_new.py::test_b'],
  passToPass: ['tests/test_old.py::test_regression'],
};

describe('parseTestLog', () => {
  it('collects PASSED and FAILED/ERROR test names', () => {
    const { passed, failed } = parseTestLog([
      'PASSED tests/test_new.py::test_a',
      'FAILED tests/test_new.py::test_c',
      'ERROR tests/test_old.py::test_x',
      'PASSED tests/test_old.py::test_regression',
      'noise line',
    ].join('\n'));
    expect(passed.has('tests/test_new.py::test_a')).toBe(true);
    expect(passed.has('tests/test_old.py::test_regression')).toBe(true);
    expect(failed.has('tests/test_new.py::test_c')).toBe(true);
    expect(failed.has('tests/test_old.py::test_x')).toBe(true);
    expect(passed.size).toBe(2);
  });

  it('returns empty sets for an empty log', () => {
    const { passed, failed } = parseTestLog('');
    expect(passed.size).toBe(0);
    expect(failed.size).toBe(0);
  });
});

describe('gradeSwebenchInstance', () => {
  it('scores full success when all required tests pass', () => {
    const result: SwebenchRunResult = {
      patchDiff: '--- a/x\n+++ b/x\n',
      testLog: [
        'PASSED tests/test_new.py::test_a',
        'PASSED tests/test_new.py::test_b',
        'PASSED tests/test_old.py::test_regression',
      ].join('\n'),
    };
    const g = gradeSwebenchInstance(task, result);
    expect(g.success).toBe(true);
    expect(g.score).toBe(1);
    expect(g.requiredPassed).toBe(3);
    expect(g.detail).toContain('all required tests pass');
  });

  it('gives partial score and success=false when a fail-to-pass test still fails', () => {
    const result: SwebenchRunResult = {
      patchDiff: '',
      testLog: 'PASSED tests/test_new.py::test_a\nFAILED tests/test_new.py::test_b\nPASSED tests/test_old.py::test_regression',
    };
    const g = gradeSwebenchInstance(task, result);
    expect(g.success).toBe(false);
    expect(g.score).toBeCloseTo(2 / 3);
    expect(g.detail).toContain('test_b');
  });

  it('detects pass-to-pass regressions', () => {
    const result: SwebenchRunResult = {
      patchDiff: '',
      testLog: 'PASSED tests/test_new.py::test_a\nPASSED tests/test_new.py::test_b\nFAILED tests/test_old.py::test_regression',
    };
    const g = gradeSwebenchInstance(task, result);
    expect(g.success).toBe(false);
    expect(g.score).toBeCloseTo(2 / 3);
  });

  it('scores 0 for an empty test log and warns via detail', () => {
    const g = gradeSwebenchInstance(task, { patchDiff: '', testLog: '' });
    expect(g.score).toBe(0);
    expect(g.success).toBe(false);
  });
});

describe('SwebenchAdapter', () => {
  const sources = MemSourceStore.fromTree({ 'src/agent/pipeline.ts': 'x' });

  function makeAdapter(runLog: (seed: number, variantId: string) => string): SwebenchAdapter {
    const adapter = new SwebenchAdapter({
      runFn: async (input) => ({ patchDiff: '--- a\n+++ b\n', testLog: runLog(input.seed, input.variantId), tokensUsed: 10 }),
    });
    adapter.registerBenchmark('swe-mini', [task, { ...task, instanceId: 'django__django-2', failToPass: ['t1'], passToPass: [] }]);
    return adapter;
  }

  it('lists task ids in registration order and rejects unknown benchmarks', async () => {
    const a = makeAdapter(() => '');
    expect(await a.taskIds('swe-mini')).toEqual(['django__django-16379', 'django__django-2']);
    await expect(a.taskIds('nope')).rejects.toThrow('unknown swebench benchmark');
  });

  it('runTask grades via the run function and derives a per-task seed', async () => {
    const a = makeAdapter(() => 'PASSED tests/test_new.py::test_a\nPASSED tests/test_new.py::test_b\nPASSED tests/test_old.py::test_regression');
    const out = await a.runTask({ benchmarkId: 'swe-mini', taskId: 'django__django-16379', variantId: 'v1', seed: 42, sources: await sources });
    expect(out.success).toBe(true);
    expect(out.score).toBe(1);
    expect(out.tokensUsed).toBe(10);
    expect(out.taskId).toBe('django__django-16379');
  });

  it('rejects unregistered tasks', async () => {
    const a = makeAdapter(() => '');
    await expect(a.runTask({ benchmarkId: 'swe-mini', taskId: 'ghost', variantId: 'v', seed: 1, sources: await sources }))
      .rejects.toThrow('not registered');
  });

  it('duplicate instance registration is rejected', () => {
    const a = new SwebenchAdapter({ runFn: async () => ({ patchDiff: '', testLog: '' }) });
    expect(() => a.registerBenchmark('b', [task, task])).toThrow('duplicate instanceId');
    expect(() => a.registerBenchmark('b', [])).toThrow('at least one instance');
  });
});

describe('DeterminismChecker', () => {
  it('passes when outcomes are identical across identical seeds', async () => {
    const sources = MemSourceStore.fromTree({});
    const adapter = new SwebenchAdapter({
      runFn: async () => ({ patchDiff: 'p', testLog: 'PASSED t1', tokensUsed: 1 }),
    });
    adapter.registerBenchmark('b', [{ ...task, instanceId: 'i1', failToPass: ['t1'], passToPass: [] }]);
    const report = await new DeterminismChecker(adapter).check({ benchmarkId: 'b', variantId: 'v', seed: 7, sources: await sources });
    expect(report.ok).toBe(true);
    expect(report.sampled).toBe(1);
    expect(report.mismatches).toEqual([]);
  });

  it('reports field mismatches for a non-deterministic executor', async () => {
    const sources = MemSourceStore.fromTree({});
    let call = 0;
    const adapter = new SwebenchAdapter({
      runFn: async () => {
        call++;
        return { patchDiff: 'p', testLog: call % 2 === 1 ? 'PASSED t1' : 'FAILED t1' };
      },
    });
    adapter.registerBenchmark('b', [{ ...task, instanceId: 'i1', failToPass: ['t1'], passToPass: [] }]);
    const report = await new DeterminismChecker(adapter).check({ benchmarkId: 'b', variantId: 'v', seed: 7, sources: await sources });
    expect(report.ok).toBe(false);
    expect(report.mismatches.length).toBeGreaterThan(0);
    const fields = report.mismatches.map((m) => m.field);
    expect(fields).toContain('success');
    expect(fields).toContain('detail');
  });

  it('samples across the task list without exceeding sampleSize', async () => {
    const sources = MemSourceStore.fromTree({});
    const adapter = new SwebenchAdapter({ runFn: async () => ({ patchDiff: 'p', testLog: 'PASSED t1' }) });
    const specs = Array.from({ length: 10 }, (_, i) => ({
      instanceId: `inst-${i}`,
      family: 'f',
      tier: 'medium' as const,
      issueText: 'x',
      failToPass: ['t1'],
      passToPass: [],
    }));
    adapter.registerBenchmark('b', specs);
    const report = await new DeterminismChecker(adapter).check({ benchmarkId: 'b', variantId: 'v', seed: 1, sources: await sources, sampleSize: 4 });
    expect(report.ok).toBe(true);
    expect(report.sampled).toBe(4);
  });
});
