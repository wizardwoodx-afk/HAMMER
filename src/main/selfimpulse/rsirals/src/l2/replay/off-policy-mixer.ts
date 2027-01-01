/**
 * Off-policy mixer — combines fresh on-policy trajectories with prioritized
 * replay samples under a mixing schedule (DeepSeekMath/GRPO practice: replay
 * is a small, freshness-decayed fraction of each batch; Schaul et al. 2016
 * arXiv:1511.05952 for PER weights). Stale or off-distribution replay entries
 * are filtered before mixing.
 */
import type { ReplayEntry, ReplaySample, RolloutTrajectory } from '../types.js';
import { PrioritizedReplayBuffer } from './prioritized-buffer.js';
import { excludeStatusFilter, minRewardFilter } from './curation-filters.js';

export interface ReplayMixConfig {
  /** Fraction of the batch drawn from replay (0 = pure on-policy). */
  replayFraction: number;
  /** Max staleness (epochs) of any replay entry in a mixed batch. */
  maxStaleness: number;
  /** Min reward for replay entries (quality gate). */
  minReplayReward: number;
  /** Replay statuses that are never mixed (failures carry no gradient). */
  excludeStatuses: readonly string[];
}

export const DEFAULT_MIX_CONFIG: ReplayMixConfig = {
  replayFraction: 0.2,
  maxStaleness: 5,
  minReplayReward: 0,
  excludeStatuses: ['model-error', 'aborted', 'budget-exceeded', 'timeout'],
};

export interface MixedBatch {
  readonly onPolicy: readonly RolloutTrajectory[];
  readonly offPolicy: readonly ReplayEntry[];
  /** IS weights aligned with offPolicy (1.0 for on-policy entries). */
  readonly importanceWeights: readonly number[];
  readonly requestedReplay: number;
  readonly gotReplay: number;
  /** True when replay was too stale/thin and the batch is purely on-policy. */
  readonly replayStarved: boolean;
}

export class OffPolicyMixer {
  readonly config: ReplayMixConfig;

  constructor(
    private readonly buffer: PrioritizedReplayBuffer,
    configInput?: Partial<ReplayMixConfig>,
  ) {
    this.config = { ...DEFAULT_MIX_CONFIG, ...configInput };
    // Baseline curation so the mixer never sees junk even when callers forget.
    this.buffer.addFilter(minRewardFilter(this.config.minReplayReward));
    this.buffer.addFilter(excludeStatusFilter(this.config.excludeStatuses));
  }

  /**
   * Mixes `onPolicyTrajectories` with a replay sample sized to the configured
   * fraction. Freshness is enforced post-sample (stale entries are dropped
   * and NOT returned to the buffer — they already decayed there).
   */
  mix(onPolicyTrajectories: readonly RolloutTrajectory[], rng: () => number = Math.random): MixedBatch {
    const requested = Math.floor(onPolicyTrajectories.length * this.config.replayFraction);
    if (requested === 0 || this.buffer.size() === 0) {
      return {
        onPolicy: onPolicyTrajectories,
        offPolicy: [],
        importanceWeights: onPolicyTrajectories.map(() => 1),
        requestedReplay: requested,
        gotReplay: 0,
        replayStarved: requested > 0,
      };
    }
    const sample: ReplaySample = this.buffer.sample(requested, rng);
    const paired = sample.entries
      .map((e, i) => ({ entry: e, weight: sample.importanceWeights[i] ?? 1 }))
      .filter((p) => p.entry.staleness <= this.config.maxStaleness);
    return {
      onPolicy: onPolicyTrajectories,
      offPolicy: paired.map((p) => p.entry),
      importanceWeights: [...onPolicyTrajectories.map(() => 1), ...paired.map((p) => p.weight)],
      requestedReplay: requested,
      gotReplay: paired.length,
      replayStarved: paired.length < requested,
    };
  }

  /** Feeds shaped trajectories into the replay buffer (per-epoch decay). */
  ingest(
    trajectories: readonly RolloutTrajectory[],
    rewards: ReadonlyMap<string, number>,
    advantages: ReadonlyMap<string, number>,
    epoch: number,
  ): number {
    let stored = 0;
    for (const traj of trajectories) {
      const reward = rewards.get(traj.trajectoryId);
      const advantage = advantages.get(traj.trajectoryId);
      if (reward === undefined || advantage === undefined) continue;
      const ok = this.buffer.insert(
        { trajectory: traj, reward, advantage, taskId: traj.taskId, epoch },
        epoch,
      );
      if (ok) stored += 1;
    }
    return stored;
  }
}
