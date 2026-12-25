/**
 * Scheduler run history: durable per-run records (job, status, duration,
 * error) backed by the infra JSONL store, with per-job last-run/next-run
 * bookkeeping and success-rate stats.
 */
import type { JsonlStore } from '../persistence/index.js';

export type RunStatus = 'success' | 'failure' | 'skipped' | 'timeout';

export interface RunRecord {
  id: string;
  job: string;
  status: RunStatus;
  startedAt: number;
  finishedAt: number;
  durationMs: number;
  error?: string;
  /** Free structured output summary (counts, result keys). */
  summary?: Record<string, unknown>;
  /** Leader owner that executed the run. */
  owner?: string;
}

export interface RunHistoryOptions {
  store: JsonlStore<RunRecord>;
  now?: () => number;
}

/**
 * RunHistory: append records, query by job, compute stats (success rate,
 * p50/p95 durations), and remember last success per job (for skip-if-fresh
 * semantics in the job runner).
 */
export class RunHistory {
  private readonly store: JsonlStore<RunRecord>;
  private readonly now: () => number;
  private seq = 0;

  constructor(opts: RunHistoryOptions) {
    this.store = opts.store;
    this.now = opts.now ?? Date.now;
  }

  /** Record a completed run. */
  async record(input: {
    job: string;
    status: RunStatus;
    startedAt: number;
    error?: string;
    summary?: Record<string, unknown>;
    owner?: string;
  }): Promise<RunRecord> {
    const finishedAt = this.now();
    const rec: RunRecord = {
      id: `run-${this.now().toString(36)}-${(this.seq++).toString(36)}`,
      job: input.job,
      status: input.status,
      startedAt: input.startedAt,
      finishedAt,
      durationMs: finishedAt - input.startedAt,
      error: input.error,
      summary: input.summary,
      owner: input.owner,
    };
    await this.store.put(rec);
    return rec;
  }

  /** All runs for a job, oldest first. */
  async forJob(job: string, limit?: number): Promise<RunRecord[]> {
    const runs = (await this.store.list((r) => r.job === job)).sort((a, b) => a.startedAt - b.startedAt);
    return limit !== undefined ? runs.slice(-limit) : runs;
  }

  /** Most recent run of a job (any status). */
  async lastRun(job: string): Promise<RunRecord | null> {
    const runs = await this.forJob(job);
    return runs.length > 0 ? runs[runs.length - 1]! : null;
  }

  /** Most recent successful run of a job. */
  async lastSuccess(job: string): Promise<RunRecord | null> {
    const runs = await this.forJob(job);
    for (let i = runs.length - 1; i >= 0; i--) {
      if (runs[i]!.status === 'success') return runs[i]!;
    }
    return null;
  }

  /** Per-job stats over recent runs. */
  async stats(job: string, window = 50): Promise<{
    total: number;
    successRate: number;
    p50Ms: number;
    p95Ms: number;
    lastError?: string;
  }> {
    const runs = await this.forJob(job, window);
    if (runs.length === 0) return { total: 0, successRate: 0, p50Ms: 0, p95Ms: 0 };
    const durations = runs.map((r) => r.durationMs).sort((a, b) => a - b);
    const pick = (p: number): number => durations[Math.min(durations.length - 1, Math.floor(p * durations.length))]!;
    const failures = runs.filter((r) => r.status !== 'success');
    return {
      total: runs.length,
      successRate: (runs.length - failures.length) / runs.length,
      p50Ms: pick(0.5),
      p95Ms: pick(0.95),
      lastError: failures.length > 0 ? failures[failures.length - 1]!.error : undefined,
    };
  }
}
