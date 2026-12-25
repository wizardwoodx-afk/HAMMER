// DistillationPipeline: iterative MASS-style loop — distill → re-evaluate →
// accept if improved (acceptance gate, rollback on regression); writes
// checksummed SFT/DPO/guidance artifacts per iteration.

import { checkAbort, newId } from '../base.js';
import { PipelineStageError } from '../errors.js';
import type { Task, Trajectory } from '../base.js';
import type { EventBus } from '../eventbus.js';
import type { ModelClient, RolloutEngine, RolloutOptions, Verifier } from '../ports.js';
import { TrajectoryCurator } from '../curation/trajectory-curator.js';
import type { CurationResult } from '../types.js';
import { buildSftExport, dedupeSftExamples } from './sft-exporter.js';
import { buildDpoExport, filterDpoByMargin } from './dpo-exporter.js';
import { buildGuidancePacks } from './guidance-packs.js';
import { AcceptanceGate } from './acceptance-gate.js';
import { writeArtifact } from './manifest.js';
import type { DistillJobOptions, ExportManifest, GuidancePack, SftExample, DpoPair, AcceptanceDecision } from '../types.js';
import { parseOrThrow, DistillJobOptionsSchema } from '../schemas.js';

export interface DistillationPipelineOptions {
  readonly outputDir: string;
  readonly job?: Partial<DistillJobOptions>;
  readonly curation?: ConstructorParameters<typeof TrajectoryCurator>[1];
  readonly rolloutOptions?: RolloutOptions;
  readonly dpoMinMargin?: number;
}

export interface DistillIterationResult {
  readonly iteration: number;
  readonly curation: CurationResult;
  readonly sft: readonly SftExample[];
  readonly dpo: readonly DpoPair[];
  readonly guidance: readonly GuidancePack[];
  readonly artifacts: readonly ExportManifest[];
  readonly acceptance: AcceptanceDecision;
}

export class DistillationPipeline {
  private readonly gate: AcceptanceGate;
  private readonly curator: TrajectoryCurator;
  private readonly job: Required<DistillJobOptions>;
  private iteration = 0;
  private baselineTrajectories: readonly Trajectory[] = [];

  constructor(
    model: ModelClient, // available for future online-distillation stages
    private readonly rollouts: RolloutEngine,
    private readonly verifier: Verifier | undefined,
    private readonly bus: EventBus,
    private readonly options: DistillationPipelineOptions,
  ) {
    this.job = parseOrThrow(DistillJobOptionsSchema, {
      minImprovement: options.job?.minImprovement ?? 0.02,
      maxRetriesPerStage: options.job?.maxRetriesPerStage ?? 2,
      sftMinCount: options.job?.sftMinCount ?? 1,
      dpoMinCount: options.job?.dpoMinCount ?? 0,
    }, 'distill job options');
    this.gate = new AcceptanceGate({ minImprovement: this.job.minImprovement });
    this.curator = new TrajectoryCurator(bus, options.curation);
  }

  /** Prime the acceptance gate with the current system's evaluation. */
  async seedBaseline(tasks: readonly Task[], signal?: AbortSignal): Promise<number> {
    checkAbort(signal);
    const trajs = await this.rollouts.runBatch(tasks, { ...this.options.rolloutOptions, workflowId: 'baseline' }, signal);
    this.baselineTrajectories = trajs;
    const scores = trajs.map((t) => t.outcome.score);
    this.gate.setBaseline(scores);
    return this.gate.currentBaseline;
  }

  /** One full iteration: re-rollout candidates, curate, export, gate. */
  async iterate(tasks: readonly Task[], signal?: AbortSignal): Promise<DistillIterationResult> {
    checkAbort(signal);
    const id = newId('djob');
    const artifacts: ExportManifest[] = [];

    // Stage: collect candidate trajectories (retry-wrapped).
    const candidates = await this.runStage(`${id}:collect`, async () => {
      return this.rollouts.runBatch(tasks, { ...this.options.rolloutOptions, workflowId: 'distill-candidate' }, signal);
    });

    // Stage: curate (filters → dedupe → pairs → stratify → select).
    const curation = await this.runStage(`${id}:curate`, async () => {
      return this.curator.curate([...this.baselineTrajectories, ...candidates], tasks, this.verifier);
    });

    const taskDescriptions = new Map(tasks.map((t) => [t.id, t.description]));

    // Stage: SFT export.
    const sft = await this.runStage(`${id}:sft`, async () => {
      const examples = dedupeSftExamples(buildSftExport(curation.winners, taskDescriptions));
      if (examples.length < this.job.sftMinCount) throw new PipelineStageError('sft', `only ${examples.length} SFT examples < min ${this.job.sftMinCount}`);
      return examples;
    });
    const sftWrite = writeArtifact(`${this.options.outputDir}/sft-iter${this.iteration}.jsonl`, 'sft', sft);
    artifacts.push(sftWrite.manifest);

    // Stage: DPO export (skip cleanly when no pairs).
    let dpo: DpoPair[] = [];
    try {
      dpo = await this.runStage(`${id}:dpo`, async () => {
        const raw = buildDpoExport(curation.pairs, tasks);
        const filtered = filterDpoByMargin(raw, this.options.dpoMinMargin ?? 0.2);
        if (filtered.length < this.job.dpoMinCount) throw new PipelineStageError('dpo', `only ${filtered.length} DPO pairs < min ${this.job.dpoMinCount}`);
        return filtered;
      });
      artifacts.push(writeArtifact(`${this.options.outputDir}/dpo-iter${this.iteration}.jsonl`, 'dpo', dpo).manifest);
    } catch (err) {
      if (!(err instanceof PipelineStageError)) throw err;
      // DPO is optional; record skip event and continue.
    }

    // Stage: EDGE guidance packs for exploration.
    const guidance = await this.runStage(`${id}:guidance`, async () => buildGuidancePacks(curation.winners, tasks));
    artifacts.push(writeArtifact(`${this.options.outputDir}/guidance-iter${this.iteration}.jsonl`, 'guidance', guidance).manifest);

    // Stage: re-evaluate distilled capability proxy — mean curated winner score.
    const candidateScores = curation.winners.map((w) => w.outcome.score);
    const acceptance = this.gate.evaluate(candidateScores);
    this.bus.emit('l3/distill.accept', { jobId: id, accepted: acceptance.accepted, delta: acceptance.delta });

    if (acceptance.accepted) {
      this.gate.promote(candidateScores);
      this.baselineTrajectories = curation.winners;
    } else {
      this.gate.rollback(); // keep previous champion artifacts authoritative
    }

    this.iteration += 1;
    return { iteration: this.iteration, curation, sft, dpo, guidance, artifacts, acceptance };
  }

  private async runStage<T>(stage: string, fn: () => Promise<T> | T): Promise<T> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= this.job.maxRetriesPerStage + 1; attempt++) {
      try {
        this.bus.emit('l3/distill.stage', { jobId: stage.split(':')[0], stage, status: 'running' });
        const result = await fn();
        this.bus.emit('l3/distill.stage', { jobId: stage.split(':')[0], stage, status: 'ok' });
        return result;
      } catch (err) {
        lastError = err;
        if (err instanceof PipelineStageError && attempt > this.job.maxRetriesPerStage) break;
        if (attempt > this.job.maxRetriesPerStage) break;
      }
    }
    this.bus.emit('l3/distill.stage', { jobId: stage.split(':')[0], stage, status: 'failed' });
    throw lastError instanceof Error ? lastError : new PipelineStageError(stage, String(lastError));
  }
}
