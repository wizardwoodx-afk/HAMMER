/**
 * Best-of-N candidate selection policies over GRPO groups: plain max-reward,
 * token-efficiency-adjusted (reward per kilo-token), and fingerprint-diverse
 * selection (highest reward subject to not duplicating an already-chosen
 * transcript). Used by rejection-sampling exports and fewshot-delta builders.
 */
import type { RolloutTrajectory } from '../types.js';
import { trajectoryFingerprint } from './rollout-store.js';

export type SelectionPolicy = 'max-reward' | 'reward-per-token' | 'diverse';

export interface SelectionCandidate {
  readonly trajectory: RolloutTrajectory;
  readonly reward: number;
}

export interface SelectionConfig {
  readonly policy: SelectionPolicy;
  /** Token-efficiency weight for 'reward-per-token' (tokens scaled per 1k). */
  readonly tokensPerKilo: number;
  /** Max distinct selections when drawing multiple winners. */
  readonly maxWinners: number;
}

export const DEFAULT_SELECTION_CONFIG: SelectionConfig = {
  policy: 'max-reward',
  tokensPerKilo: 1000,
  maxWinners: 1,
};

/** Single-winner selection under the configured policy. */
export function selectWinner(
  candidates: readonly SelectionCandidate[],
  config: SelectionConfig = DEFAULT_SELECTION_CONFIG,
): SelectionCandidate | undefined {
  if (candidates.length === 0) return undefined;
  const scored = [...candidates].map((c) => ({ c, key: sortKey(c, config) }));
  // Maximize the policy key; ties by fewer tokens then trajectoryId.
  scored.sort((a, b) => {
    if (b.key !== a.key) return b.key - a.key;
    if (a.c.trajectory.totalTokens !== b.c.trajectory.totalTokens) {
      return a.c.trajectory.totalTokens - b.c.trajectory.totalTokens;
    }
    return a.c.trajectory.trajectoryId.localeCompare(b.c.trajectory.trajectoryId);
  });
  return scored[0].c;
}

function sortKey(c: SelectionCandidate, config: SelectionConfig): number {
  switch (config.policy) {
    case 'max-reward':
      return c.reward;
    case 'reward-per-token':
      return c.reward / (1 + c.trajectory.totalTokens / config.tokensPerKilo);
    case 'diverse':
      return c.reward;
    default: {
      const exhaustive: never = config.policy;
      throw new Error(`unknown selection policy: ${String(exhaustive)}`);
    }
  }
}

/**
 * Multi-winner selection: greedily picks the best remaining candidate whose
 * transcript fingerprint differs from every already-selected winner (diverse
 * best-of-N for fewshot exemplar packs).
 */
export function selectDiverseWinners(
  candidates: readonly SelectionCandidate[],
  config: SelectionConfig = DEFAULT_SELECTION_CONFIG,
): SelectionCandidate[] {
  const remaining = [...candidates].sort(
    (a, b) =>
      sortKey(b, config) - sortKey(a, config) ||
      a.trajectory.totalTokens - b.trajectory.totalTokens ||
      a.trajectory.trajectoryId.localeCompare(b.trajectory.trajectoryId),
  );
  const winners: SelectionCandidate[] = [];
  const seenFingerprints = new Set<string>();
  for (const c of remaining) {
    if (winners.length >= config.maxWinners) break;
    const fp = trajectoryFingerprint(c.trajectory);
    if (seenFingerprints.has(fp)) continue;
    seenFingerprints.add(fp);
    winners.push(c);
  }
  return winners;
}

/** Best candidate per task across many groups (cross-task fewshot packs). */
export function bestPerTask(
  candidates: readonly SelectionCandidate[],
  config: SelectionConfig = DEFAULT_SELECTION_CONFIG,
): Map<string, SelectionCandidate> {
  const byTask = new Map<string, SelectionCandidate[]>();
  for (const c of candidates) {
    const bucket = byTask.get(c.trajectory.taskId);
    if (bucket === undefined) byTask.set(c.trajectory.taskId, [c]);
    else bucket.push(c);
  }
  const out = new Map<string, SelectionCandidate>();
  for (const [taskId, bucket] of byTask) {
    const winner = selectWinner(bucket, config);
    if (winner !== undefined) out.set(taskId, winner);
  }
  return out;
}
