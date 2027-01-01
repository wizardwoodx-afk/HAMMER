// Distillation job runner: multi-stage job orchestration with retries,
// manifests, checksummed artifacts, and persistent job state (JSONL-backed).

import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { checkAbort, newId } from '../base.js';
import { toRsiralsError, PipelineStageError } from '../errors.js';
import type { EventBus } from '../eventbus.js';
import type { Task } from '../base.js';
import type { ModelClient, RolloutEngine, Verifier } from '../ports.js';
import { DistillationPipeline } from './pipeline.js';
import type { DistillationPipelineOptions, DistillIterationResult } from './pipeline.js';
import type { ExportManifest, DistillStageResult } from '../types.js';
import { verifyArtifact } from './manifest.js';

export interface JobState {
  readonly jobId: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  stages: DistillStageResult[];
  artifacts: ExportManifest[];
  iterations: number;
  error?: string;
  readonly startedAt: number;
  finishedAt?: number;
}

export interface JobRunnerOptions {
  readonly statePath?: string;
  readonly iterations?: number; // default 1
}

export class DistillJobRunner {
  private jobs = new Map<string, JobState>();

  constructor(
    private readonly pipeline: DistillationPipeline,
    private readonly bus: EventBus,
    private readonly options: JobRunnerOptions = {},
  ) {
    if (options.statePath && existsSync(options.statePath)) {
      try {
        const parsed: unknown = JSON.parse(readFileSync(options.statePath, 'utf8'));
        if (Array.isArray(parsed)) {
          for (const job of parsed as JobState[]) this.jobs.set(job.jobId, job);
        }
      } catch {
        // tolerate corrupt state; start fresh
      }
    }
  }

  /** Run a full distillation job (N iterations), persisting state + artifacts. */
  async runJob(tasks: readonly Task[], signal?: AbortSignal): Promise<JobState> {
    checkAbort(signal);
    const jobId = newId('job');
    const state: JobState = {
      jobId,
      status: 'running',
      stages: [],
      artifacts: [],
      iterations: 0,
      startedAt: Date.now(),
    };
    this.jobs.set(jobId, state);
    this.persist();

    try {
      await this.seedBaselineStage(state, tasks, signal);
      const iterations = this.options.iterations ?? 1;
      for (let i = 0; i < iterations; i++) {
        checkAbort(signal);
        const result = await this.pipeline.iterate(tasks, signal);
        state.iterations += 1;
        state.artifacts.push(...result.artifacts);
        for (const a of result.artifacts) {
          const check = verifyArtifact(a.artifact, a);
          state.stages.push({
            stage: `verify:${a.artifact}`,
            status: check.valid ? 'ok' : 'failed',
            attempts: 1,
            artifacts: [a],
            detail: check.valid ? 'checksum ok' : `checksum mismatch (expected ${a.sha256})`,
          });
          // A failed integrity check must fail the job: publishing a corrupt
          // artifact as a completed distillation is fail-open.
          if (!check.valid) {
            throw new PipelineStageError('verify', `artifact checksum verification failed for ${a.artifact}`, { artifact: a.artifact });
          }
        }
        this.persist();
      }
      state.status = 'completed';
    } catch (err) {
      const e = toRsiralsError(err);
      state.status = 'failed';
      state.error = `${e.code}: ${e.message}`;
    } finally {
      state.finishedAt = Date.now();
      this.persist();
    }

    this.bus.emit('l3/distill.stage', { jobId, stage: 'job', status: state.status });
    return state;
  }

  getJob(jobId: string): JobState | undefined {
    return this.jobs.get(jobId);
  }

  allJobs(): readonly JobState[] {
    return [...this.jobs.values()];
  }

  private async seedBaselineStage(state: JobState, tasks: readonly Task[], signal?: AbortSignal): Promise<void> {
    const attempts = 3;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        const baseline = await this.pipeline.seedBaseline(tasks, signal);
        state.stages.push({ stage: 'seed-baseline', status: 'ok', attempts: attempt, artifacts: [], detail: `baseline=${baseline.toFixed(3)}` });
        return;
      } catch (err) {
        if (signal?.aborted) throw err;
        if (attempt === attempts) {
          state.stages.push({ stage: 'seed-baseline', status: 'failed', attempts: attempt, artifacts: [], detail: String(err) });
          throw err;
        }
      }
    }
  }

  private persist(): void {
    if (!this.options.statePath) return;
    mkdirSync(join(this.options.statePath, '..'), { recursive: true });
    writeFileSync(this.options.statePath, JSON.stringify([...this.jobs.values()], null, 2), 'utf8');
  }
}

/** Convenience: construct a fully-wired pipeline for a job runner. */
export function createPipeline(
  model: ModelClient,
  rollouts: RolloutEngine,
  bus: EventBus,
  verifier: Verifier | undefined,
  options: DistillationPipelineOptions,
): DistillationPipeline {
  return new DistillationPipeline(model, rollouts, verifier, bus, options);
}

export type { DistillIterationResult, ExportManifest };
