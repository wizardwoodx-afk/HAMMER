/**
 * Frozen benchmark registry spec: suites are config-controlled, hash-pinned,
 * deep-frozen, tamper-detecting; never self-modified by the agent.
 * Also covers adapter grading + deterministic task seeding.
 */
import { describe, expect, it } from 'vitest';
import {
  FrozenBenchmarkRegistry,
  taskSeed,
} from '../../src/l4/evaluation/benchmark-registry.js';
import { RegistryAdapter, gradeExactMatch } from '../../src/l4/evaluation/adapters.js';
import { BenchmarkFrozenError, BenchmarkIntegrityError } from '../../src/l4/errors.js';
import { ValidationError } from '../../src/core/errors/index.js';
import { MemSourceStore } from './helpers.js';

function input(overrides?: Partial<Parameters<FrozenBenchmarkRegistry['register']>[0]>): Parameters<FrozenBenchmarkRegistry['register']>[0] {
  return {
    benchmarkId: 'polyglot-mini',
    name: 'Polyglot Mini',
    version: '1.0.0',
    tasks: [
      { taskId: 't1', input: '1+1=?', gradingKey: '2', family: 'math' },
      { taskId: 't2', input: 'capital of France?', gradingKey: 'paris', family: 'trivia' },
    ],
    ...(overrides ?? {}),
  };
}

describe('FrozenBenchmarkRegistry', () => {
  it('registers suites and pins a content hash', () => {
    const reg = new FrozenBenchmarkRegistry();
    const suite = reg.register(input());
    expect(suite.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(suite.tasks[0]!.family).toBe('math');
    expect(suite.tasks[0]!.tier).toBe('medium');
  });

  it('rejects re-registration with different content (frozen suites)', () => {
    const reg = new FrozenBenchmarkRegistry();
    reg.register(input());
    expect(() =>
      reg.register(input({ tasks: [input().tasks[0]!, { taskId: 't2', input: 'changed', gradingKey: '2' }] })),
    ).toThrow(BenchmarkFrozenError);
  });

  it('is idempotent for identical re-registration', () => {
    const reg = new FrozenBenchmarkRegistry();
    const first = reg.register(input());
    const second = reg.register(input());
    expect(second).toBe(first);
    expect(reg.ids()).toEqual(['polyglot-mini']);
  });

  it('verifies content hash on access and detects in-memory tampering', () => {
    const reg = new FrozenBenchmarkRegistry();
    reg.register(input());
    const suite = reg.get('polyglot-mini');
    expect(Object.isFrozen(suite)).toBe(true);
    expect(Object.isFrozen(suite.tasks)).toBe(true);
    // simulate in-memory tampering: swap the stored suite for a mutated copy
    const mutated = { ...suite, tasks: [{ ...suite.tasks[0]!, gradingKey: '9' }, suite.tasks[1]!], contentHash: suite.contentHash };
    (reg as unknown as { suites: Map<string, unknown> }).suites.set('polyglot-mini', mutated);
    expect(() => reg.get('polyglot-mini')).toThrow(BenchmarkIntegrityError);
  });

  it('refuses suites without tasks or with duplicate task ids', () => {
    const reg = new FrozenBenchmarkRegistry();
    expect(() => reg.register(input({ tasks: [] }))).toThrow(ValidationError);
    expect(() =>
      reg.register(input({ tasks: [input().tasks[0]!, { taskId: 't1', input: 'x', gradingKey: 'y' }] })),
    ).toThrow(ValidationError);
  });

  it('reports gate-enabled suites and normalized weights', () => {
    const reg = new FrozenBenchmarkRegistry();
    reg.register(input());
    reg.register(input({ benchmarkId: 'swe-bench-mini', name: 'SWE mini', weight: 3 }));
    reg.register(input({ benchmarkId: 'diag-only', name: 'diag', gateEnabled: false }));
    expect(reg.gateSuiteIds()).toEqual(['polyglot-mini', 'swe-bench-mini']);
    const weights = reg.normalizedWeights();
    expect(weights['polyglot-mini']).toBeCloseTo(0.25, 6);
    expect(weights['swe-bench-mini']).toBeCloseTo(0.75, 6);
    expect(weights['diag-only']).toBeUndefined();
  });

  it('manifest export redacts task content', () => {
    const reg = new FrozenBenchmarkRegistry();
    reg.register(input());
    const manifest = reg.exportManifest();
    expect(manifest[0]).toEqual({
      benchmarkId: 'polyglot-mini',
      version: '1.0.0',
      contentHash: expect.any(String),
      taskCount: 2,
      gateEnabled: true,
      weight: 1,
    });
    expect(JSON.stringify(manifest)).not.toContain('capital of France');
  });
});

describe('determinism + grading', () => {
  it('derives stable per-task seeds from (runSeed, benchmark, task)', () => {
    const a = taskSeed(1337, 'suite-a', 'task-1');
    expect(a).toBe(taskSeed(1337, 'suite-a', 'task-1'));
    expect(a).not.toBe(taskSeed(1338, 'suite-a', 'task-1'));
    expect(a).not.toBe(taskSeed(1337, 'suite-a', 'task-2'));
    expect(a).not.toBe(taskSeed(1337, 'suite-b', 'task-1'));
  });

  it('grades exact, normalized and regex keys deterministically', () => {
    expect(gradeExactMatch('Paris ', 'paris')).toBe(true);
    expect(gradeExactMatch('the answer\n  is 2', 'the answer is 2')).toBe(true);
    expect(gradeExactMatch('42', 're:^[0-9]+$')).toBe(true);
    expect(gradeExactMatch('abc', 're:^[0-9]+$')).toBe(false);
    expect(gradeExactMatch('nope', '2')).toBe(false);
  });

  it('RegistryAdapter runs tasks through the executor port with seeded prompts', async () => {
    const reg = new FrozenBenchmarkRegistry();
    reg.register(input());
    const seen: Array<{ prompt: string; seed: number }> = [];
    const adapter = new RegistryAdapter(reg, async ({ prompt, seed }) => {
      seen.push({ prompt, seed });
      return { answer: '2', tokensUsed: 10 };
    });
    const sources = await MemSourceStore.fromTree({ 'src/a.ts': 'a\n' });
    const outcome = await adapter.runTask({
      benchmarkId: 'polyglot-mini',
      taskId: 't1',
      variantId: 'v1',
      seed: 1337,
      sources,
    });
    expect(outcome.success).toBe(true);
    expect(outcome.score).toBe(1);
    expect(seen[0]!.seed).toBe(taskSeed(1337, 'polyglot-mini', 't1'));
    expect(seen[0]!.prompt).toContain('1+1=?');
    await expect(
      adapter.runTask({ benchmarkId: 'polyglot-mini', taskId: 'ghost', variantId: 'v1', seed: 1, sources }),
    ).rejects.toThrow(/not in benchmark/);
  });
});
