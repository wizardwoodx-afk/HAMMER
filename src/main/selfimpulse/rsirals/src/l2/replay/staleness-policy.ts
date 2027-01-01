/**
 * Replay staleness policy: blends entry age into PER priorities and schedules
 * the replay-to-on-policy ratio across training. Old trajectories come from
 * an outdated policy (importance weights under-correct for large policy drift
 * — arXiv:1802.01561 safe policy improvement), so decay and ratio scheduling
 * keep off-policy replay from drowning fresh on-policy signal.
 */
import type { ReplayEntry } from '../types.js';
import { ReplayError } from '../errors.js';

export interface StalenessConfig {
  /** Exponential decay factor per epoch of age. */
  readonly decayPerEpoch: number;
  /** Entries older than this many epochs are hard-evicted. */
  readonly maxAgeEpochs: number;
  /** Blend weight of the age-decay into the stored priority (0..1). */
  readonly blendWeight: number;
}

export const DEFAULT_STALENESS_CONFIG: StalenessConfig = {
  decayPerEpoch: 0.9,
  maxAgeEpochs: 12,
  blendWeight: 0.5,
};

/** Age of an entry in epochs relative to the current epoch. */
export function ageEpochs(entry: ReplayEntry, currentEpoch: number): number {
  return Math.max(0, currentEpoch - entry.epoch);
}

/** Exponential staleness factor: decayPerEpoch^age, floored at 0.01. */
export function stalenessFactor(entry: ReplayEntry, currentEpoch: number, config: Partial<StalenessConfig> = {}): number {
  const cfg = { ...DEFAULT_STALENESS_CONFIG, ...config };
  const age = ageEpochs(entry, currentEpoch);
  return Math.max(0.01, cfg.decayPerEpoch ** age);
}

/**
 * Blends staleness into each entry's priority: priority ← (1−w)·priority +
 * w·priority·factor, and updates the `staleness` bookkeeping field. Mutates
 * entries in place (the buffer owns them), returning the updated list.
 */
export function applyStaleness(entries: readonly ReplayEntry[], currentEpoch: number, config: Partial<StalenessConfig> = {}): ReplayEntry[] {
  const cfg = { ...DEFAULT_STALENESS_CONFIG, ...config };
  for (const entry of entries) {
    const factor = stalenessFactor(entry, currentEpoch, cfg);
    entry.priority = (1 - cfg.blendWeight) * entry.priority + cfg.blendWeight * entry.priority * factor;
    entry.staleness = factor;
  }
  return [...entries];
}

/** Partitions entries into keep/evict by maxAgeEpochs. */
export function evictStale(entries: readonly ReplayEntry[], currentEpoch: number, config: Partial<StalenessConfig> = {}): { keep: ReplayEntry[]; evicted: ReplayEntry[] } {
  const cfg = { ...DEFAULT_STALENESS_CONFIG, ...config };
  const keep: ReplayEntry[] = [];
  const evicted: ReplayEntry[] = [];
  for (const entry of entries) {
    if (ageEpochs(entry, currentEpoch) > cfg.maxAgeEpochs) evicted.push(entry);
    else keep.push(entry);
  }
  return { keep, evicted };
}

export type RatioSchedule = 'constant' | 'linear-decay' | 'warmup';

export interface ReplayRatioConfig {
  readonly schedule: RatioSchedule;
  /** Initial (or constant) replay fraction in [0,1]. */
  readonly initialRatio: number;
  /** Final ratio for decaying schedules. */
  readonly finalRatio: number;
  /** Epochs over which the schedule transitions. */
  readonly transitionEpochs: number;
}

export const DEFAULT_REPLAY_RATIO_CONFIG: ReplayRatioConfig = {
  schedule: 'linear-decay',
  initialRatio: 0.5,
  finalRatio: 0.1,
  transitionEpochs: 20,
};

export function validateReplayRatioConfig(config: ReplayRatioConfig): void {
  if (config.initialRatio < 0 || config.initialRatio > 1 || config.finalRatio < 0 || config.finalRatio > 1) {
    throw new ReplayError('replay ratios must lie in [0,1]');
  }
  if (config.transitionEpochs < 1) throw new ReplayError('transitionEpochs must be ≥ 1');
}

/** Replay fraction at the given epoch under the configured schedule. */
export function replayRatioAt(epoch: number, config: Partial<ReplayRatioConfig> = {}): number {
  const cfg = { ...DEFAULT_REPLAY_RATIO_CONFIG, ...config };
  validateReplayRatioConfig(cfg);
  switch (cfg.schedule) {
    case 'constant':
      return cfg.initialRatio;
    case 'linear-decay': {
      const t = Math.min(1, epoch / cfg.transitionEpochs);
      return cfg.initialRatio + (cfg.finalRatio - cfg.initialRatio) * t;
    }
    case 'warmup': {
      // Warmup: start at finalRatio, ramp to initialRatio over transition.
      const t = Math.min(1, epoch / cfg.transitionEpochs);
      return cfg.finalRatio + (cfg.initialRatio - cfg.finalRatio) * t;
    }
  }
}

/**
 * Splits a mixed training batch budget into replay vs on-policy counts:
 * returns how many slots go to replay under the epoch's ratio (≥0, ≤ total).
 */
export function splitBatchBudget(totalSlots: number, epoch: number, config: Partial<ReplayRatioConfig> = {}): { replaySlots: number; onPolicySlots: number; ratio: number } {
  if (totalSlots < 0 || !Number.isInteger(totalSlots)) throw new ReplayError('totalSlots must be a non-negative integer');
  const ratio = replayRatioAt(epoch, config);
  const replaySlots = Math.round(totalSlots * ratio);
  return { replaySlots, onPolicySlots: totalSlots - replaySlots, ratio };
}
