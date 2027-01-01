/**
 * Trainer metrics: per-epoch reward curves, skill-reuse-rate, KL drift,
 * exported-artifact manifests (SAGE training telemetry, arXiv:2512.17102 §exp).
 */
import type {
  EpochMetrics,
  ExportManifestEntry,
  GroupAdvantage,
  RewardBreakdown,
  RolloutTrajectory,
} from '../types.js';
import { computeStats, type RewardDistributionStats } from '../rewards/sanity.js';
import { meanOf, stdOf } from '../advantage/grpo.js';
import { klDrift } from '../advantage/kl.js';

export interface EpochRawInputs {
  readonly epoch: number;
  readonly trajectories: readonly RolloutTrajectory[];
  readonly breakdowns: readonly RewardBreakdown[];
  readonly groupAdvantages: readonly GroupAdvantage[];
  /** logprob pairs for KL drift (sampled vs reference); empty when unavailable. */
  readonly logprobPairs?: readonly { sampledLogprobs: readonly number[]; referenceLogprobs?: readonly number[] }[];
  readonly dpoPairsExported: number;
  readonly sftExamplesExported: number;
  readonly manifest: readonly ExportManifestEntry[];
}

export interface SkillReuseReport {
  readonly skillReuseRate: number;
  readonly meanSkillBonus: number;
  readonly reusedSkillIds: readonly string[];
  readonly trajectoriesReusing: number;
}

export class TrainerMetricsCollector {
  private readonly rewardCurve: { step: number; mean: number }[] = [];
  private readonly epochHistory: EpochMetrics[] = [];
  private readonly manifests: ExportManifestEntry[] = [];

  /** Computes full epoch metrics from raw trainer outputs. */
  computeEpochMetrics(inputs: EpochRawInputs): EpochMetrics {
    const rewardStats: RewardDistributionStats = computeStats(inputs.breakdowns.map((b) => b.totalReward));
    const reuse = this.skillReuseReport(inputs.trajectories, inputs.breakdowns);
    const advantages = inputs.groupAdvantages.flatMap((g) => g.entries.map((e) => e.advantage));
    const drift = inputs.logprobPairs !== undefined ? klDrift(inputs.logprobPairs) : 0;
    const hackingFlagCount = inputs.breakdowns.reduce((a, b) => a + b.hackingFlags.length, 0);

    // The current epoch's own point is part of the reported curve; the curve
    // tracks the verifiable outcome reward (base, pre-shaping).
    const curveStats = computeStats(inputs.breakdowns.map((b) => b.baseReward));
    this.rewardCurve.push({ step: inputs.epoch, mean: curveStats.mean });

    const metrics: EpochMetrics = {
      epoch: inputs.epoch,
      meanReward: rewardStats.mean,
      stdReward: rewardStats.std,
      successRate:
        inputs.trajectories.length === 0
          ? 0
          : inputs.trajectories.filter((t) => t.status === 'completed').length / inputs.trajectories.length,
      skillReuseRate: reuse.skillReuseRate,
      meanSkillBonus: reuse.meanSkillBonus,
      meanAdvantage: meanOf(advantages),
      klDrift: drift,
      meanTotalTokens: meanOf(inputs.trajectories.map((t) => t.totalTokens)),
      hackingFlagCount,
      dpoPairsExported: inputs.dpoPairsExported,
      sftExamplesExported: inputs.sftExamplesExported,
      trajectoriesConsumed: inputs.trajectories.length,
      rewardCurve: [...this.rewardCurve],
    };

    this.epochHistory.push(metrics);
    this.manifests.push(...inputs.manifest);
    return metrics;
  }

  /** Skill-reuse telemetry: fraction of trajectories that actually reused a conditioned skill. */
  skillReuseReport(
    trajectories: readonly RolloutTrajectory[],
    breakdowns: readonly RewardBreakdown[],
  ): SkillReuseReport {
    const reuseCount = trajectories.filter((t) => t.skillsUsed.length > 0).length;
    const ids = [...new Set(trajectories.flatMap((t) => t.skillsUsed))];
    return {
      skillReuseRate: trajectories.length === 0 ? 0 : reuseCount / trajectories.length,
      meanSkillBonus: meanOf(breakdowns.map((b) => b.skillBonus)),
      reusedSkillIds: ids,
      trajectoriesReusing: reuseCount,
    };
  }

  /** Advantage diagnostics across a batch of groups. */
  advantageDiagnostics(groups: readonly GroupAdvantage[]): {
    meanAdvantage: number;
    stdAdvantage: number;
    zeroSignalGroups: number;
  } {
    const all = groups.flatMap((g) => g.entries.map((e) => e.advantage));
    return {
      meanAdvantage: meanOf(all),
      stdAdvantage: stdOf(all),
      zeroSignalGroups: groups.filter((g) => g.stdReward < 1e-9).length,
    };
  }

  getRewardCurve(): readonly { step: number; mean: number }[] {
    return [...this.rewardCurve];
  }

  getEpochHistory(): readonly EpochMetrics[] {
    return [...this.epochHistory];
  }

  getManifest(): readonly ExportManifestEntry[] {
    return [...this.manifests];
  }

  /** Best epoch by eval success rate across history. */
  bestEpoch(): EpochMetrics | undefined {
    if (this.epochHistory.length === 0) return undefined;
    return this.epochHistory.reduce((best, m) => (m.successRate > best.successRate ? m : best));
  }

  reset(): void {
    this.rewardCurve.length = 0;
    this.epochHistory.length = 0;
    this.manifests.length = 0;
  }

  /** Restores history after a checkpoint resume (curve rebuilt from epochs). */
  restoreHistory(history: readonly EpochMetrics[]): void {
    this.epochHistory.push(...history);
    this.rewardCurve.push(...history.map((m) => ({ step: m.epoch, mean: m.meanReward })));
  }
}
