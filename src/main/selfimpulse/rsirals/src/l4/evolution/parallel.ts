/**
 * ParallelEvaluator — bounded-concurrency evaluation of several variants
 * against the frozen suites (ReHarness arXiv:2610.12668 parallel evaluation
 * pool). Preserves deterministic per-task seeds; failures isolate per
 * variant so one crashed candidate doesn't kill the batch.
 */
import { CancelledError } from '../../core/errors/index.js';
import type { EventBus } from '../../core/eventbus/bus.js';
import type { SuiteEvalReport } from '../schemas.js';
import type { BenchmarkExecutor, HarnessSourceStore } from '../ports.js';
import { BenchmarkRunner, type RunnerOptions } from '../evaluation/runner.js';
import { FrozenBenchmarkRegistry } from '../evaluation/benchmark-registry.js';

export interface ParallelEvalItem {
  variantId: string;
  sources: HarnessSourceStore;
}

export interface ParallelEvalResult {
  variantId: string;
  ok: boolean;
  reports?: SuiteEvalReport[];
  error?: string;
}

export class ParallelEvaluator {
  private readonly runner: BenchmarkRunner;

  constructor(
    registry: FrozenBenchmarkRegistry,
    executor: BenchmarkExecutor,
    private readonly concurrency: number,
    bus?: EventBus,
  ) {
    if (concurrency < 1) throw new Error('parallel evaluator concurrency must be >= 1');
    this.runner = new BenchmarkRunner(registry, executor, bus);
  }

  /**
   * Evaluate every item against all gate-enabled suites, at most
   * `concurrency` variants in flight. Result order matches input order.
   */
  async evaluateBatch(input: {
    items: ParallelEvalItem[];
    options: RunnerOptions;
    benchmarkIds?: string[];
  }): Promise<ParallelEvalResult[]> {
    const results: ParallelEvalResult[] = new Array(input.items.length);
    let next = 0;
    const width = Math.min(this.concurrency, input.items.length);
    const workers = Array.from({ length: width }, async () => {
      while (true) {
        if (input.options.signal?.aborted) throw new CancelledError('parallel evaluation aborted');
        const idx = next++;
        if (idx >= input.items.length) return;
        const item = input.items[idx]!;
        try {
          const reports = await this.runner.evaluateAll({
            variantId: item.variantId,
            sources: item.sources,
            options: input.options,
            benchmarkIds: input.benchmarkIds,
          });
          results[idx] = { variantId: item.variantId, ok: true, reports };
        } catch (e) {
          results[idx] = {
            variantId: item.variantId,
            ok: false,
            error: e instanceof Error ? e.message : String(e),
          };
        }
      }
    });
    await Promise.all(workers);
    return results;
  }
}
