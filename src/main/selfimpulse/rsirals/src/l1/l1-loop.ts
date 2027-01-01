/**
 * L1Loop — the autonomous improvement loop driver for the Reflect layer.
 * Wraps the L1Engine with a run/pause lifecycle, telemetry capture, periodic
 * job cadence and a bounded episode-batch processor so an outer agent (or the
 * CLI) can drive reflection continuously without hand-rolling wiring.
 */
import { L1Engine, type EpisodeProcessedResult, type L1EngineConfig, type L1Status } from './l1-engine.js';
import { L1Telemetry } from './l1-telemetry.js';
import type { L1EventBus } from './ports.js';
import type { EpisodeRecord } from './schemas/episode.js';

export interface LoopOptions {
  /** Batch size for processBatch (default 32). */
  batchSize?: number;
  /** Run periodic jobs after every N processed episodes (0 = only manual). */
  periodicEvery?: number;
  /** Stop the loop after this many processed episodes (0 = unbounded). */
  maxEpisodes?: number;
  /** Abort this many ms after each periodic job (0 = no cool-off). */
  coolOffMs?: number;
}

export const DEFAULT_LOOP_OPTIONS: Required<LoopOptions> = {
  batchSize: 32,
  periodicEvery: 10,
  maxEpisodes: 0,
  coolOffMs: 0,
};

export interface LoopRunReport {
  processed: number;
  failed: number;
  skillsCreated: number;
  skillsUpdated: number;
  edgeActions: number;
  memoriesWritten: number;
  durationMs: number;
  stoppedBecause: 'batch-empty' | 'max-episodes' | 'aborted';
}

/** Driving shell around L1Engine: batching, cadence, telemetry. */
export class L1Loop {
  readonly telemetry: L1Telemetry;
  private readonly opts: Required<LoopOptions>;
  private processedSincePeriodic = 0;
  private totalProcessed = 0;
  private running = false;

  constructor(
    readonly engine: L1Engine,
    bus: L1EventBus | undefined,
    options: LoopOptions = {},
  ) {
    this.opts = { ...DEFAULT_LOOP_OPTIONS, ...options };
    this.telemetry = new L1Telemetry();
    if (bus) {
      // Wrap the caller's bus so both the engine events and telemetry flow.
      const original = bus.emit.bind(bus);
      bus.emit = (type: string, payload: unknown) => {
        this.telemetry.observe(type, payload);
        original(type, payload);
      };
    }
  }

  get isRunning(): boolean {
    return this.running;
  }

  /** Start the engine and the loop. */
  async start(signal?: AbortSignal): Promise<void> {
    await this.engine.start(signal);
    this.running = true;
  }

  /** Stop the engine; loop becomes inert (process* throws). */
  stop(): void {
    this.engine.stop();
    this.running = false;
  }

  /**
   * Process a batch of finished episodes through the engine. Individual
   * episode failures are contained (counted, not thrown) unless aborted.
   */
  async processBatch(
    episodes: EpisodeRecord[],
    signal?: AbortSignal,
  ): Promise<LoopRunReport> {
    if (!this.running) {
      await this.start(signal);
    }
    const t0 = Date.now();
    const report: LoopRunReport = {
      processed: 0,
      failed: 0,
      skillsCreated: 0,
      skillsUpdated: 0,
      edgeActions: 0,
      memoriesWritten: 0,
      durationMs: 0,
      stoppedBecause: 'batch-empty',
    };
    const batch = episodes.slice(0, this.opts.batchSize);
    for (const ep of batch) {
      signal?.throwIfAborted();
      if (this.opts.maxEpisodes > 0 && this.totalProcessed >= this.opts.maxEpisodes) {
        report.stoppedBecause = 'max-episodes';
        break;
      }
      let result: EpisodeProcessedResult;
      try {
        result = await this.engine.processEpisode(ep, signal);
      } catch (err) {
        if (signal?.aborted) {
          report.stoppedBecause = 'aborted';
          break;
        }
        report.failed++;
        continue;
      }
      this.totalProcessed++;
      this.processedSincePeriodic++;
      report.processed++;
      report.skillsCreated += result.skillsCreated;
      report.skillsUpdated += result.skillsUpdated;
      report.edgeActions += result.edgeActions;
      report.memoriesWritten += result.memoriesWritten;
      this.telemetry.observeLatency('episodes', result.durationMs, {
        in: result.memoriesWritten * 50, // coarse proxy; engines report real usage elsewhere
      });
    }
    if (
      report.processed > 0 &&
      this.opts.periodicEvery > 0 &&
      this.processedSincePeriodic >= this.opts.periodicEvery
    ) {
      this.processedSincePeriodic = 0;
      await this.engine.runPeriodicJobs(signal);
      if (this.opts.coolOffMs > 0) await sleep(this.opts.coolOffMs, signal);
    }
    report.durationMs = Date.now() - t0;
    return report;
  }

  /** Convenience: drain an async iterable of episodes (e.g. a run queue). */
  async drain(
    source: AsyncIterable<EpisodeRecord> | Iterable<EpisodeRecord>,
    signal?: AbortSignal,
  ): Promise<LoopRunReport> {
    const totals: LoopRunReport = {
      processed: 0,
      failed: 0,
      skillsCreated: 0,
      skillsUpdated: 0,
      edgeActions: 0,
      memoriesWritten: 0,
      durationMs: 0,
      stoppedBecause: 'batch-empty',
    };
    const buffer: EpisodeRecord[] = [];
    for await (const ep of source as AsyncIterable<EpisodeRecord>) {
      signal?.throwIfAborted();
      buffer.push(ep);
      if (buffer.length >= this.opts.batchSize) {
        const report = await this.processBatch(buffer.splice(0, this.opts.batchSize), signal);
        mergeReports(totals, report);
        if (report.stoppedBecause === 'aborted' || report.stoppedBecause === 'max-episodes') {
          totals.stoppedBecause = report.stoppedBecause;
          return totals;
        }
      }
    }
    if (buffer.length > 0) {
      const report = await this.processBatch(buffer, signal);
      mergeReports(totals, report);
    }
    return totals;
  }

  /** Full status snapshot (engine status + loop + telemetry). */
  async status(signal?: AbortSignal): Promise<L1Status & { loop: { running: boolean; totalProcessed: number }; telemetry: ReturnType<L1Telemetry['snapshot']> }> {
    const engineStatus = await this.engine.status(signal);
    return {
      ...engineStatus,
      loop: { running: this.running, totalProcessed: this.totalProcessed },
      telemetry: this.telemetry.snapshot(),
    };
  }
}

function mergeReports(target: LoopRunReport, src: LoopRunReport): void {
  target.processed += src.processed;
  target.failed += src.failed;
  target.skillsCreated += src.skillsCreated;
  target.skillsUpdated += src.skillsUpdated;
  target.edgeActions += src.edgeActions;
  target.memoriesWritten += src.memoriesWritten;
  target.durationMs += src.durationMs;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
      },
      { once: true },
    );
  });
}

/** Config passthrough for callers constructing engine + loop together. */
export type LoopEngineConfig = L1EngineConfig;
