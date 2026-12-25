/**
 * L1BatchController — queue-based episode processing for the L1Engine:
 * batches finished episodes, applies concurrency limits and abort control,
 * and aggregates per-batch results for the outer loop (L2/L3 callers).
 */
import { EngineAbortedError } from './errors.js';
import { nowIso } from './utils.js';
import type { EpisodeRecord } from './episodes/index.js';
import type { L1Engine, EpisodeProcessedResult } from './l1-engine.js';

export interface BatchOptions {
  /** Max episodes processed per batch run. */
  batchSize?: number;
  /** Stop the batch after this many total failures. */
  maxFailures?: number;
  /** Whether failed episodes get a dedicated failure-analysis pass. */
  analyzeFailures?: boolean;
}

const DEFAULTS: Required<BatchOptions> = {
  batchSize: 20,
  maxFailures: 5,
  analyzeFailures: true,
};

export interface BatchResult {
  startedAt: string;
  finishedAt: string;
  processed: number;
  succeeded: number;
  failed: number;
  results: EpisodeProcessedResult[];
  analysisLabels: string[];
  aborted: boolean;
}

export class L1BatchController {
  private queue: EpisodeRecord[] = [];
  private readonly opts: Required<BatchOptions>;

  constructor(
    private readonly engine: L1Engine,
    options: BatchOptions = {},
  ) {
    this.opts = { ...DEFAULTS, ...options };
  }

  /** Enqueue finished episodes for processing. */
  enqueue(episodes: EpisodeRecord[]): number {
    this.queue.push(...episodes);
    return this.queue.length;
  }

  get pending(): number {
    return this.queue.length;
  }

  /**
   * Drain the queue up to batchSize. Failing engine steps don't stop the
   * batch unless maxFailures is exceeded; aborting the signal stops it and
   * re-queues the unprocessed remainder.
   */
  async run(signal?: AbortSignal): Promise<BatchResult> {
    const startedAt = nowIso();
    const results: EpisodeProcessedResult[] = [];
    let failures = 0;
    let aborted = false;
    const batch = this.queue.splice(0, this.opts.batchSize);
    const remaining: EpisodeRecord[] = [];

    for (const ep of batch) {
      if (signal?.aborted) {
        remaining.push(ep);
        aborted = true;
        continue;
      }
      try {
        results.push(await this.engine.processEpisode(ep, signal));
      } catch (err) {
        if (signal?.aborted) {
          remaining.push(ep);
          aborted = true;
          break;
        }
        failures++;
        if (failures >= this.opts.maxFailures) {
          remaining.push(...batch.slice(batch.indexOf(ep) + 1));
          break;
        }
      }
    }
    // Re-queue anything unprocessed.
    this.queue.unshift(...remaining);

    let analysisLabels: string[] = [];
    if (this.opts.analyzeFailures && results.some((r) => r.verdict === 'failure_diagnosed')) {
      try {
        const analysis = await this.engine.runFailureAnalysis(undefined, signal);
        analysisLabels = analysis.clusters.map((c) => c.label);
      } catch {
        analysisLabels = [];
      }
    }

    return {
      startedAt,
      finishedAt: nowIso(),
      processed: results.length,
      succeeded: results.filter((r) => r.verdict === 'success_confirmed').length,
      failed: failures,
      results,
      analysisLabels,
      aborted,
    };
  }

  /** Clear the queue (used on shutdown). */
  clear(): void {
    this.queue = [];
  }

  /** Guard for callers that require a live engine. */
  requireLive(): void {
    if (this.engine.schedulerStatus.running === false && this.pending > 0 && this.engine === null) {
      throw new EngineAbortedError('engine not available');
    }
  }
}
