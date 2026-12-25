/**
 * Resume orchestration for interrupted evolution runs (ReHarness
 * arXiv:2610.12668 run resumability). The EvolutionLoop owns `resumeFrom`
 * for its in-memory state; the ResumePlanner handles the on-disk side:
 * load the latest checkpoint, validate the champion against the archive,
 * settle in-flight variants (interrupted mid-evaluation) into a terminal
 * state, and produce the exact resume arguments for the loop.
 */
import type { VariantArchive } from '../archive/variant-archive.js';
import type { CheckpointStore } from './checkpoint.js';
import { CheckpointError } from '../errors.js';
import { EvolutionLoopError } from '../errors.js';

export interface ResumePlan {
  runId: string;
  /** Loop resume arguments (champion + budget + iteration counter). */
  resume: { championId: string; budget: { tokensSpent: number; costCents: number; iterationsUsed: number }; iteration: number };
  /** Variants that were mid-flight and are now settled. */
  settled: Array<{ variantId: string; previousStatus: string; action: 'rolled-back' }>;
  /** Human-readable diagnostics of what the planner found. */
  notes: string[];
}

export interface ResumePlannerOptions {
  /** Settle in-flight variants as 'rolled-back' with this audit reason. */
  settleReason?: string;
}

/**
 * Prepares a crashed/interrupted run for resumption. Fail-closed: refuses
 * to resume when the checkpoint is missing or the champion vanished.
 */
export class ResumePlanner {
  constructor(
    private readonly archive: VariantArchive,
    private readonly checkpoints: CheckpointStore,
    private readonly options: ResumePlannerOptions = {},
  ) {}

  /**
   * Load + validate + settle. Idempotent: a second call finds no in-flight
   * variants (they were settled) and returns the same resume arguments.
   */
  async prepare(): Promise<ResumePlan> {
    const checkpoint = await this.checkpoints.load();
    if (!checkpoint) {
      throw new CheckpointError('cannot resume: no checkpoint found', {});
    }
    const notes: string[] = [];
    const champion = await this.archive.get(checkpoint.championId);
    if (!champion) {
      throw new EvolutionLoopError('checkpoint champion missing from archive', {
        championId: checkpoint.championId,
        runId: checkpoint.runId,
      });
    }
    notes.push(`champion ${champion.id} (score ${champion.compositeScore.toFixed(3)}, status ${champion.status})`);
    if (champion.status !== 'accepted') {
      notes.push(`champion status is '${champion.status}'; archive champion() will re-elect at bootstrap`);
    }

    const settled: ResumePlan['settled'] = [];
    for (const variantId of checkpoint.inFlight) {
      const record = await this.archive.get(variantId);
      if (!record) {
        notes.push(`in-flight variant ${variantId} not in archive (never archived); skipping`);
        continue;
      }
      if (record.status === 'evaluating' || record.status === 'proposed') {
        await this.archive.setStatus(variantId, 'rolled-back', {
          rejectionReason: this.options.settleReason ?? 'run interrupted mid-evaluation; settled on resume',
        });
        settled.push({ variantId, previousStatus: record.status, action: 'rolled-back' });
        notes.push(`settled in-flight ${variantId} (${record.status}) as rolled-back`);
      } else {
        notes.push(`in-flight ${variantId} already terminal (${record.status}); no action`);
      }
    }

    return {
      runId: checkpoint.runId,
      resume: {
        championId: checkpoint.championId,
        budget: checkpoint.budget,
        iteration: checkpoint.iteration,
      },
      settled,
      notes,
    };
  }
}
