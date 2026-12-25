/**
 * BenchmarkRunner — executes a harness variant against frozen benchmark
 * suites through a BenchmarkExecutor port, with deterministic seed control
 * and per-task timeouts. Produces SuiteEvalReports (validated by schemas.ts).
 *
 * DGM (arXiv:2505.22954) evaluation stage: the variant's materialized source
 * tree is run against the frozen suite; scores feed the regression gate.
 */
import { EventBus } from '../../core/eventbus/bus.js';
import { wilsonLowerBound } from '../../core/types/benchmark.js';
import { CancelledError } from '../../core/errors/index.js';
import { SuiteEvalReportSchema, type SuiteEvalReport } from '../schemas.js';
import type { BenchmarkExecutor, HarnessSourceStore } from '../ports.js';
import { FrozenBenchmarkRegistry, taskSeed } from './benchmark-registry.js';

export interface RunnerOptions {
  /** Master run seed; per-task seeds derive deterministically. */
  seed: number;
  confidenceLevel: number;
  perTaskTimeoutMs: number;
  maxTokensPerTask: number;
  signal?: AbortSignal;
  /** Parallel task concurrency (default 1 = deterministic sequential). */
  concurrency?: number;
}

export class BenchmarkRunner {
  private readonly registry: FrozenBenchmarkRegistry;
  private readonly executor: BenchmarkExecutor;
  private readonly bus?: EventBus;

  constructor(registry: FrozenBenchmarkRegistry, executor: BenchmarkExecutor, bus?: EventBus) {
    this.registry = registry;
    this.executor = executor;
    this.bus = bus;
  }

  /**
   * Evaluate one variant against one suite. Task order is the frozen suite
   * order; seeds derive from (runSeed, benchmarkId, taskId) so a re-run of
   * the same variant reproduces outcomes exactly (determinism contract).
   */
  async evaluate(input: {
    variantId: string;
    benchmarkId: string;
    sources: HarnessSourceStore;
    options: RunnerOptions;
  }): Promise<SuiteEvalReport> {
    const { variantId, benchmarkId, sources, options } = input;
    const suite = this.registry.get(benchmarkId);
    const outcomes: SuiteEvalReport['outcomes'] = [];
    let totalTokens = 0;
    const concurrency = Math.max(1, options.concurrency ?? 1);
    const tasks = suite.tasks.map((t) => t.taskId);

    // Bounded-concurrency task execution with fixed per-task indices so
    // result order matches suite order regardless of completion order.
    const results: Array<{ index: number; outcome: Awaited<ReturnType<BenchmarkExecutor['runTask']>> } | null> =
      new Array(tasks.length).fill(null);
    let nextIndex = 0;
    const workers = Array.from({ length: Math.min(concurrency, tasks.length) }, async () => {
      while (true) {
        if (options.signal?.aborted) throw new CancelledError('benchmark evaluation aborted');
        const idx = nextIndex++;
        if (idx >= tasks.length) return;
        const taskId = tasks[idx]!;
        const seed = taskSeed(options.seed, benchmarkId, taskId);
        const outcome = await withTimeout(
          this.executor.runTask({
            benchmarkId,
            taskId,
            variantId,
            seed,
            sources,
            signal: options.signal,
          }),
          options.perTaskTimeoutMs,
          `${benchmarkId}/${taskId}`,
        );
        results[idx] = { index: idx, outcome };
      }
    });
    await Promise.all(workers);

    for (const r of results) {
      if (!r) continue;
      totalTokens += r.outcome.tokensUsed;
      outcomes.push({
        taskId: r.outcome.taskId,
        success: r.outcome.success,
        score: r.outcome.score,
        durationMs: r.outcome.durationMs,
        tokensUsed: r.outcome.tokensUsed,
        ...(r.outcome.detail ? { detail: r.outcome.detail.slice(0, 4000) } : {}),
        warnings: r.outcome.warnings ?? [],
      });
    }

    const n = outcomes.length;
    if (n === 0) throw new Error(`benchmark ${benchmarkId} produced no outcomes for ${variantId}`);
    const successes = outcomes.filter((o) => o.success).length;
    const meanScore = outcomes.reduce((a, o) => a + o.score, 0) / n;
    const report: SuiteEvalReport = SuiteEvalReportSchema.parse({
      benchmarkId,
      suiteHash: suite.contentHash,
      variantId,
      seed: options.seed,
      outcomes,
      stats: {
        passRate: successes / n,
        meanScore,
        passRateLowerBound: wilsonLowerBound(successes, n, options.confidenceLevel),
        meanTokens: totalTokens / n,
        totalDurationMs: outcomes.reduce((a, o) => a + o.durationMs, 0),
        confidenceLevel: options.confidenceLevel,
        n,
      },
      evaluatedAt: Date.now(),
    });
    this.bus?.publish('l4.variant.evaluated', {
      variantId,
      benchmarkId,
      score: report.stats.meanScore,
      gatePassed: report.stats.passRateLowerBound > 0,
    }, { skipValidation: true, meta: { source: 'l4.benchmark-runner', traceId: `l4-${variantId}` } });
    return report;
  }

  /** Evaluate a variant against every gate-enabled suite (sequential suites). */
  async evaluateAll(input: {
    variantId: string;
    sources: HarnessSourceStore;
    options: RunnerOptions;
    benchmarkIds?: string[];
  }): Promise<SuiteEvalReport[]> {
    const ids = input.benchmarkIds ?? this.registry.gateSuiteIds();
    const reports: SuiteEvalReport[] = [];
    for (const id of ids) {
      if (input.options.signal?.aborted) throw new CancelledError('benchmark evaluation aborted');
      reports.push(await this.evaluate({ variantId: input.variantId, benchmarkId: id, sources: input.sources, options: input.options }));
    }
    return reports;
  }
}

/** Reject with a descriptive error after `ms`. */
function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`task ${label} timed out after ${ms}ms`)), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}
