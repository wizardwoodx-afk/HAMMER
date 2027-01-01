/**
 * GRPO group sampler utilities: builds the per-candidate sampling configs for
 * a group (seeded temperature jitter for diversity), validates group integrity
 * (G candidates, single task, candidate indices), and computes group-level
 * quality diagnostics used to skip zero-signal groups (arXiv:2402.03300 §4).
 */
import type { RolloutGroup, RolloutSamplingConfig, RolloutTask, RolloutTrajectory } from '../types.js';
import { RolloutError } from '../errors.js';

export interface GroupSamplerConfig {
  /** Temperature jitter half-width around the base temperature. */
  readonly temperatureJitter: number;
  /** Deterministic per-candidate seed offset stride (seed + i·stride). */
  readonly seedStride: number;
  /** Minimum distinct final answers for a group to carry learning signal. */
  readonly minDistinctAnswers: number;
}

export const DEFAULT_GROUP_SAMPLER_CONFIG: GroupSamplerConfig = {
  temperatureJitter: 0.1,
  seedStride: 1,
  minDistinctAnswers: 1,
};

/**
 * Builds G sampling configs for one group: candidate i uses temperature
 * jittered symmetrically in [T−j, T+j] (clamped to [0,2]) and seed base+i·stride
 * so groups are reproducible yet diverse (GRPO group sampling).
 */
export function candidateSamplingConfigs(
  base: RolloutSamplingConfig,
  groupSize: number,
  rng: () => number,
  config: GroupSamplerConfig = DEFAULT_GROUP_SAMPLER_CONFIG,
): RolloutSamplingConfig[] {
  if (groupSize < 2) {
    throw new RolloutError(`GRPO groups need ≥ 2 candidates, got ${groupSize}`);
  }
  const configs: RolloutSamplingConfig[] = [];
  for (let i = 0; i < groupSize; i += 1) {
    const jitterSpan = config.temperatureJitter * (2 * rng() - 1);
    const temperature = Math.min(2, Math.max(0, base.temperature + jitterSpan));
    configs.push({
      ...base,
      temperature,
      seed: base.seed === undefined ? undefined : base.seed + i * config.seedStride,
    });
  }
  return configs;
}

/** Validates group integrity; throws RolloutError with a precise message. */
export function validateGroup(group: RolloutGroup, expectedGroupSize: number): void {
  if (group.candidates.length !== expectedGroupSize) {
    throw new RolloutError(
      `group ${group.taskId}: expected ${expectedGroupSize} candidates, found ${group.candidates.length}`,
    );
  }
  const taskIds = new Set(group.candidates.map((c) => c.taskId));
  if (taskIds.size !== 1 || !taskIds.has(group.taskId)) {
    throw new RolloutError(`group ${group.taskId}: candidates span tasks ${[...taskIds].join(', ')}`);
  }
  const ids = new Set<string>();
  for (const c of group.candidates) {
    if (ids.has(c.trajectoryId)) {
      throw new RolloutError(`group ${group.taskId}: duplicate trajectoryId ${c.trajectoryId}`);
    }
    ids.add(c.trajectoryId);
    if (c.candidateIndex < 0 || c.candidateIndex >= expectedGroupSize) {
      throw new RolloutError(`group ${group.taskId}: candidateIndex ${c.candidateIndex} out of range`);
    }
  }
}

export interface GroupSignalDiagnostics {
  readonly rewardSpread: number;
  readonly distinctAnswers: number;
  readonly zeroVariance: boolean;
  /** True when the group must be skipped (no usable gradient signal). */
  readonly skip: boolean;
  readonly reason?: string;
}

/**
 * Group-signal diagnostics: zero-variance groups (all candidates same reward)
 * contribute nothing under group-relative baselines and are skipped; degenerate
 * groups where every candidate emitted the identical answer are flagged.
 */
export function groupSignalDiagnostics(
  candidates: readonly RolloutTrajectory[],
  rewards: ReadonlyMap<string, number>,
  config: GroupSamplerConfig = DEFAULT_GROUP_SAMPLER_CONFIG,
): GroupSignalDiagnostics {
  const rewardValues = candidates.map((c) => rewards.get(c.trajectoryId)).filter((r): r is number => r !== undefined);
  if (rewardValues.length < 2) {
    return { rewardSpread: 0, distinctAnswers: distinctAnswers(candidates), zeroVariance: true, skip: true, reason: 'fewer than 2 rewarded candidates' };
  }
  const mean = rewardValues.reduce((a, x) => a + x, 0) / rewardValues.length;
  const variance = rewardValues.reduce((a, x) => a + (x - mean) ** 2, 0) / rewardValues.length;
  const distinct = distinctAnswers(candidates);
  const zeroVariance = variance < 1e-12;
  if (zeroVariance) {
    return { rewardSpread: 0, distinctAnswers: distinct, zeroVariance, skip: true, reason: 'zero reward variance' };
  }
  if (distinct < config.minDistinctAnswers) {
    return { rewardSpread: Math.sqrt(variance), distinctAnswers: distinct, zeroVariance, skip: true, reason: 'all candidates identical' };
  }
  return { rewardSpread: Math.sqrt(variance), distinctAnswers: distinct, zeroVariance, skip: false };
}

function distinctAnswers(candidates: readonly RolloutTrajectory[]): number {
  return new Set(candidates.map((c) => c.finalAnswer.trim())).size;
}

/**
 * Groups a flat candidate list by taskId into GRPO group structure, assigning
 * candidate indices in submission order and preserving per-candidate chain
 * metadata. Used by engines that produce candidates concurrently.
 */
export function assembleGroups(
  requestId: string,
  tasks: readonly RolloutTask[],
  candidates: readonly RolloutTrajectory[],
  groupSize: number,
): RolloutGroup[] {
  const byTask = new Map<string, RolloutTrajectory[]>();
  for (const c of candidates) {
    const bucket = byTask.get(c.taskId);
    if (bucket === undefined) byTask.set(c.taskId, [c]);
    else bucket.push(c);
  }
  const groups: RolloutGroup[] = [];
  for (const task of tasks) {
    const bucket = byTask.get(task.id);
    if (bucket === undefined || bucket.length < groupSize) continue;
    // Deterministic order: candidateIndex then trajectoryId.
    bucket.sort((a, b) => a.candidateIndex - b.candidateIndex || a.trajectoryId.localeCompare(b.trajectoryId));
    groups.push({ taskId: task.id, requestId, candidates: bucket.slice(0, groupSize) });
  }
  return groups;
}
