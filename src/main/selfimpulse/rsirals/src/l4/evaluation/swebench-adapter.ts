/**
 * SWE-bench-style harness adapter (Polyglot grading semantics) implementing
 * the BenchmarkExecutor port (DGM arXiv:2505.22954 evaluation; ReHarness
 * arXiv:2610.12668 frozen-suite determinism). Tasks are repo-level: the
 * variant's harness produces a patch, a test log is produced, and grading
 * enforces FAIL_TO_PASS (must flip to passing) + PASS_TO_PASS (must stay
 * passing). Includes a DeterminismChecker that re-runs a sample of tasks
 * under identical seeds and asserts byte-identical outcomes.
 */
import { taskSeed, type FrozenBenchmarkSuite } from './benchmark-registry.js';
import type { BenchmarkExecutor, BenchmarkTaskOutcome, HarnessSourceStore } from '../ports.js';

/** A repo-level task: instance id + the tests that grade the patch. */
export interface SwebenchTaskSpec {
  /** e.g. "django__django-16379". */
  instanceId: string;
  family: string;
  tier: 'easy' | 'medium' | 'hard';
  /** Issue text / prompt served to the variant harness. */
  issueText: string;
  /** Tests that MUST pass after the patch (were failing before). */
  failToPass: string[];
  /** Tests that MUST still pass after the patch. */
  passToPass: string[];
  maxTokens?: number;
}

/** Result of one harness attempt at an instance. */
export interface SwebenchRunResult {
  /** Unified diff the harness produced against the repo (may be empty). */
  patchDiff: string;
  /** Test-runner output; graded via PASSED/FAILED name lines. */
  testLog: string;
  tokensUsed?: number;
  durationMs?: number;
}

/**
 * Repo executor port: given an instance + the variant's harness sources +
 * seed, run the harness and return the patch + test log. Concrete bindings
 * (docker SWE-bench runner, Polyglot grader) implement this; L4 core only
 * consumes the interface.
 */
export type SwebenchRunFn = (input: {
  task: SwebenchTaskSpec;
  variantId: string;
  seed: number;
  sources: HarnessSourceStore;
  signal?: AbortSignal;
}) => Promise<SwebenchRunResult>;

/** Parse test names from a log: lines "PASSED <name>" / "FAILED <name>". */
export function parseTestLog(log: string): { passed: Set<string>; failed: Set<string> } {
  const passed = new Set<string>();
  const failed = new Set<string>();
  for (const raw of log.split('\n')) {
    const line = raw.trim();
    let m = /^PASSED\s+(.+)$/.exec(line);
    if (m) {
      passed.add(m[1]!.trim());
      continue;
    }
    m = /^(?:FAILED|ERROR)\s+(.+)$/.exec(line);
    if (m) failed.add(m[1]!.trim());
  }
  return { passed, failed };
}

/**
 * SWE-bench grading: score = (failToPass now passing + passToPass still
 * passing) / total required tests. success only when ALL required tests
 * pass — the instance-level binary used by the official leaderboard.
 */
export function gradeSwebenchInstance(
  task: SwebenchTaskSpec,
  result: SwebenchRunResult,
): { success: boolean; score: number; requiredPassed: number; requiredTotal: number; detail: string } {
  const { passed, failed } = parseTestLog(result.testLog);
  const required = [...task.failToPass, ...task.passToPass];
  const requiredPassed = required.filter((t) => passed.has(t)).length;
  const requiredTotal = required.length;
  const failures = required.filter((t) => !passed.has(t));
  const score = requiredTotal === 0 ? 0 : requiredPassed / requiredTotal;
  // A test both reported passing and failing is inconsistent — treat as failed.
  const inconsistent = task.failToPass.filter((t) => passed.has(t) && failed.has(t));
  const success = requiredTotal > 0 && requiredPassed === requiredTotal && inconsistent.length === 0;
  const detail = requiredPassed === requiredTotal
    ? 'all required tests pass'
    : `failed required tests: ${failures.slice(0, 5).join(', ')}${failures.length > 5 ? ` (+${failures.length - 5} more)` : ''}`;
  return { success, score: Math.round(score * 1000) / 1000, requiredPassed, requiredTotal, detail };
}

export interface SwebenchAdapterOptions {
  id?: string;
  runFn: SwebenchRunFn;
}

/**
 * BenchmarkExecutor over SWE-bench-style tasks. Task ids map 1:1 to
 * instanceIds; per-instance seeds derive from (runSeed, benchmarkId, task)
 * so re-runs are byte-identical (determinism contract).
 */
export class SwebenchAdapter implements BenchmarkExecutor {
  readonly id: string;
  private readonly runFn: SwebenchRunFn;
  private readonly tasks = new Map<string, Map<string, SwebenchTaskSpec>>(); // benchmarkId -> taskId -> spec

  constructor(options: SwebenchAdapterOptions) {
    this.id = options.id ?? 'swebench-adapter';
    this.runFn = options.runFn;
  }

  /** Register (or replace) the task list for a benchmark id. */
  registerBenchmark(benchmarkId: string, specs: SwebenchTaskSpec[]): void {
    if (specs.length === 0) throw new Error(`benchmark ${benchmarkId} must have at least one instance`);
    const map = new Map<string, SwebenchTaskSpec>();
    for (const s of specs) {
      if (map.has(s.instanceId)) throw new Error(`duplicate instanceId ${s.instanceId}`);
      map.set(s.instanceId, s);
    }
    this.tasks.set(benchmarkId, map);
  }

  async taskIds(benchmarkId: string): Promise<string[]> {
    const map = this.tasks.get(benchmarkId);
    if (!map) throw new Error(`unknown swebench benchmark: ${benchmarkId}`);
    return [...map.keys()];
  }

  async runTask(input: {
    benchmarkId: string;
    taskId: string;
    variantId: string;
    seed: number;
    sources: HarnessSourceStore;
    signal?: AbortSignal;
  }): Promise<BenchmarkTaskOutcome> {
    const map = this.tasks.get(input.benchmarkId);
    const task = map?.get(input.taskId);
    if (!task) throw new Error(`task ${input.taskId} not registered for ${input.benchmarkId}`);
    const seed = taskSeed(input.seed, input.benchmarkId, input.taskId);
    const started = Date.now();
    const result = await this.runFn({
      task,
      variantId: input.variantId,
      seed,
      sources: input.sources,
      signal: input.signal,
    });
    const grade = gradeSwebenchInstance(task, result);
    return {
      taskId: input.taskId,
      success: grade.success,
      score: grade.score,
      durationMs: result.durationMs ?? Date.now() - started,
      tokensUsed: result.tokensUsed ?? 0,
      detail: grade.detail,
      warnings: grade.requiredTotal === 0 ? ['instance declares no required tests; scored 0'] : [],
    };
  }
}

export interface DeterminismReport {
  ok: boolean;
  sampled: number;
  mismatches: Array<{ benchmarkId: string; taskId: string; field: string; first: string; second: string }>;
}

/**
 * DeterminismChecker: re-executes a sample of (variant, task) pairs twice
 * under the same seed and compares outcomes field-by-field. Non-deterministic
 * adapters break the regression gate's assumptions, so this is a hard audit.
 */
export class DeterminismChecker {
  constructor(private readonly executor: BenchmarkExecutor) {}

  async check(input: {
    benchmarkId: string;
    variantId: string;
    seed: number;
    sources: HarnessSourceStore;
    /** Max tasks sampled (default 5, evenly spaced over the task list). */
    sampleSize?: number;
    signal?: AbortSignal;
  }): Promise<DeterminismReport> {
    const allIds = await this.executor.taskIds(input.benchmarkId);
    const size = Math.min(input.sampleSize ?? 5, allIds.length);
    const step = allIds.length / size;
    const sampled: string[] = [];
    for (let i = 0; i < size; i++) sampled.push(allIds[Math.floor(i * step)]!);

    const mismatches: DeterminismReport['mismatches'] = [];
    for (const taskId of sampled) {
      const common = { benchmarkId: input.benchmarkId, taskId, variantId: input.variantId, seed: input.seed, sources: input.sources, signal: input.signal };
      const a = await this.executor.runTask(common);
      const b = await this.executor.runTask(common);
      const fields: Array<keyof BenchmarkTaskOutcome> = ['success', 'score', 'detail'];
      for (const f of fields) {
        const va = String(a[f] ?? '');
        const vb = String(b[f] ?? '');
        if (va !== vb) {
          mismatches.push({ benchmarkId: input.benchmarkId, taskId, field: String(f), first: va, second: vb });
        }
      }
    }
    return { ok: mismatches.length === 0, sampled: sampled.length, mismatches };
  }
}

/** Helper: build SWE-bench specs from a frozen suite's registry-shaped input. */
export function specsFromSuite(suite: FrozenBenchmarkSuite): SwebenchTaskSpec[] {
  return suite.tasks.map((t) => ({
    instanceId: t.taskId,
    family: t.family,
    tier: t.tier,
    issueText: t.input,
    failToPass: [`test:${t.taskId}`],
    passToPass: [],
    ...(t.maxTokens !== undefined ? { maxTokens: t.maxTokens } : {}),
  }));
}
