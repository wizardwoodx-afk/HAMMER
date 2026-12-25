/**
 * EvalRunner — held-out evaluation between training epochs (SAGE §evaluation).
 * Runs the RolloutEngine at low temperature over eval tasks, verifies with the
 * VerifierRegistry, and emits an EvalReport consumed by early stopping and
 * curriculum frontier estimation.
 */
import type { RLContext, RolloutTask, RewardBreakdown, VerifierOutcome } from '../types.js';
import { RolloutEngine } from '../rollouts/rollout-engine.js';
import { RewardShaper } from '../rewards/reward-shaper.js';
import { VerifierRegistry } from '../rewards/verifier-registry.js';
import { TrainingLoopError } from '../errors.js';

export interface EvalRunnerConfig {
  /** Candidates per eval task (more = lower-variance success estimate). */
  groupSize: number;
  temperature: number;
  topP: number;
  maxTokensPerTurn: number;
  timeoutMs: number;
  maxConcurrency: number;
}

export const DEFAULT_EVAL_CONFIG: EvalRunnerConfig = {
  groupSize: 4,
  temperature: 0.2,
  topP: 0.9,
  maxTokensPerTurn: 2048,
  timeoutMs: 60_000,
  maxConcurrency: 8,
};

export interface EvalReport {
  readonly epoch: number;
  readonly evalTaskCount: number;
  readonly trajectories: number;
  /** Mean verifiable success rate over eval tasks (primary early-stop metric). */
  readonly successRate: number;
  /** Mean shaped reward (secondary diagnostic). */
  readonly meanReward: number;
  /** Per-task success rates (curriculum frontier updates). */
  readonly perTaskSuccess: Readonly<Record<string, number>>;
  /** Wall-clock duration in ms. */
  readonly durationMs: number;
  /** Any trajectory failures (model errors/timeouts) during eval. */
  readonly failureCount: number;
}

export class EvalRunner {
  readonly config: EvalRunnerConfig;
  private readonly registry: VerifierRegistry;
  private readonly engine: RolloutEngine;

  constructor(ctx: RLContext, registry: VerifierRegistry, configInput?: Partial<EvalRunnerConfig>) {
    this.config = { ...DEFAULT_EVAL_CONFIG, ...configInput };
    this.registry = registry;
    this.engine = new RolloutEngine(ctx, { reportSkillUsage: false, maxTurns: 16 });
  }

  /**
   * Runs held-out evaluation. Throws TrainingLoopError when the eval task set
   * is empty (silently returning 1.0 would corrupt early stopping).
   */
  async run(
    epoch: number,
    evalTasks: readonly RolloutTask[],
    signal?: AbortSignal,
  ): Promise<EvalReport> {
    if (evalTasks.length === 0) {
      throw new TrainingLoopError('eval task set is empty — refusing to fabricate a success rate');
    }
    const startedAt = Date.now();
    const rollouts = await this.engine.execute(
      {
        requestId: `eval-${epoch}`,
        groupSize: this.config.groupSize,
        tasks: evalTasks,
        sampling: {
          temperature: this.config.temperature,
          topP: this.config.topP,
          maxTokensPerTurn: this.config.maxTokensPerTurn,
          timeoutMs: this.config.timeoutMs,
        },
        maxConcurrency: this.config.maxConcurrency,
        policyVersionId: `eval-epoch-${epoch}`,
      },
      signal,
    );

    const shaper = new RewardShaper(this.registry, { stepPenalty: 0, formatWeight: 0 }, undefined);
    const breakdowns: RewardBreakdown[] = [];
    for (const group of rollouts.groups) {
      const shaped = await shaper.shapeGroup(group, signal);
      breakdowns.push(...shaped.map((s) => s.breakdown));
    }

    const perTask: Record<string, { total: number; passed: number }> = {};
    for (const b of breakdowns) {
      const group = rollouts.groups.find((g) => g.candidates.some((c) => c.trajectoryId === b.trajectoryId));
      if (group === undefined) continue;
      const slot = (perTask[group.taskId] ??= { total: 0, passed: 0 });
      slot.total += 1;
      if (b.baseReward >= 1 - 1e-9) slot.passed += 1;
    }
    const perTaskSuccess: Record<string, number> = {};
    for (const [taskId, slot] of Object.entries(perTask)) {
      perTaskSuccess[taskId] = slot.total === 0 ? 0 : slot.passed / slot.total;
    }

    const successRate = Object.keys(perTaskSuccess).length === 0
      ? 0
      : Object.values(perTaskSuccess).reduce((a, x) => a + x, 0) / Object.keys(perTaskSuccess).length;
    const meanReward =
      breakdowns.length === 0 ? 0 : breakdowns.reduce((a, b) => a + b.totalReward, 0) / breakdowns.length;
    const failureCount = rollouts.groups
      .flatMap((g) => g.candidates)
      .filter((c) => c.status !== 'completed' && c.status !== 'salvaged').length;

    return {
      epoch,
      evalTaskCount: evalTasks.length,
      trajectories: breakdowns.length,
      successRate,
      meanReward,
      perTaskSuccess,
      durationMs: Date.now() - startedAt,
      failureCount,
    };
  }
}

/** Converts verifier outcomes of an eval into a simple pass count (helper). */
export function countPassed(outcomes: readonly VerifierOutcome[]): number {
  return outcomes.filter((o) => o.passed).length;
}
