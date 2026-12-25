/**
 * Benchmark adapter interface (Polyglot / SWE-bench-style harness adapter)
 * plus a deterministic in-process adapter for registry-defined suites.
 *
 * An adapter bridges the frozen suite's task definitions to the
 * BenchmarkExecutor port: it renders the task input for the variant's
 * harness, runs it, and grades the response against the grading key.
 * External harnesses (SWE-bench docker runners, Polyglot graders) implement
 * the same interface; L4 core never imports them directly.
 */
import { taskSeed, type FrozenBenchmarkRegistry, type FrozenBenchmarkSuite } from './benchmark-registry.js';
import type { BenchmarkExecutor, BenchmarkTaskOutcome, HarnessSourceStore } from '../ports.js';

/**
 * Adapter contract: execute one (variant, task) pair. Implementations MUST:
 *  - be deterministic under the provided seed
 *  - honor the AbortSignal
 *  - never mutate the suite (it is deep-frozen anyway)
 */
export interface SuiteHarnessAdapter {
  readonly id: string;
  /** Render the model-facing prompt for a task (variant sources may inform it). */
  renderPrompt(task: FrozenBenchmarkSuite['tasks'][number], sources: HarnessSourceStore): Promise<string>;
  /** Execute + grade one task, producing a normalized outcome. */
  execute(input: {
    suite: FrozenBenchmarkSuite;
    task: FrozenBenchmarkSuite['tasks'][number];
    variantId: string;
    seed: number;
    sources: HarnessSourceStore;
    signal?: AbortSignal;
  }): Promise<BenchmarkTaskOutcome>;
}

/**
 * RegistryAdapter: runs tasks through a pluggable task-executor function.
 * Grading is deterministic exact/normalized-match by default; inject a
 * custom grader for fuzzy or verifier-based scoring.
 */
export class RegistryAdapter implements BenchmarkExecutor {
  readonly id: string;
  private readonly registry: FrozenBenchmarkRegistry;
  private readonly runFn: (input: {
    suite: FrozenBenchmarkSuite;
    prompt: string;
    gradingKey: string;
    seed: number;
    sources: HarnessSourceStore;
    signal?: AbortSignal;
  }) => Promise<{ answer: string; tokensUsed?: number; durationMs?: number }>;

  constructor(
    registry: FrozenBenchmarkRegistry,
    runFn: RegistryAdapter['runFn'],
    id = 'registry-adapter',
  ) {
    this.registry = registry;
    this.runFn = runFn;
    this.id = id;
  }

  async taskIds(benchmarkId: string): Promise<string[]> {
    return this.registry.get(benchmarkId).tasks.map((t) => t.taskId);
  }

  async runTask(input: {
    benchmarkId: string;
    taskId: string;
    variantId: string;
    seed: number;
    sources: HarnessSourceStore;
    signal?: AbortSignal;
  }): Promise<BenchmarkTaskOutcome> {
    const suite = this.registry.get(input.benchmarkId);
    const task = suite.tasks.find((t) => t.taskId === input.taskId);
    if (!task) {
      throw new Error(`task ${input.taskId} not in benchmark ${input.benchmarkId}`);
    }
    const seed = taskSeed(input.seed, input.benchmarkId, input.taskId);
    const prompt = `${task.input}\n\n(seed ${seed})`;
    const started = Date.now();
    const result = await this.runFn({
      suite,
      prompt,
      gradingKey: task.gradingKey,
      seed,
      sources: input.sources,
      signal: input.signal,
    });
    const success = gradeExactMatch(result.answer, task.gradingKey);
    return {
      taskId: task.taskId,
      success,
      score: success ? 1 : 0,
      durationMs: result.durationMs ?? Date.now() - started,
      tokensUsed: result.tokensUsed ?? 0,
      detail: success ? 'exact match' : 'answer did not match grading key',
    };
  }
}

/**
 * Normalized-match grading: trim, collapse whitespace, case-insensitive
 * comparison; grading keys of the form "re:<pattern>" are treated as regex.
 */
export function gradeExactMatch(answer: string, gradingKey: string): boolean {
  const key = gradingKey.trim();
  if (key.startsWith('re:')) {
    try {
      return new RegExp(key.slice(3)).test(answer);
    } catch {
      return false;
    }
  }
  return normalizeAnswer(answer) === normalizeAnswer(key);
}

function normalizeAnswer(s: string): string {
  return s.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * AdapterRegistry: named adapter lookup used by the benchmark runner so the
 * evolution loop stays decoupled from concrete harness adapters.
 */
export class AdapterRegistry {
  private readonly adapters = new Map<string, SuiteHarnessAdapter>();

  register(adapter: SuiteHarnessAdapter): void {
    if (this.adapters.has(adapter.id)) {
      throw new Error(`adapter '${adapter.id}' already registered`);
    }
    this.adapters.set(adapter.id, adapter);
  }

  get(id: string): SuiteHarnessAdapter {
    const a = this.adapters.get(id);
    if (!a) throw new Error(`unknown adapter '${id}'; registered: ${[...this.adapters.keys()].join(', ')}`);
    return a;
  }

  ids(): string[] {
    return [...this.adapters.keys()];
  }
}
