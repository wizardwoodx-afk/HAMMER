/**
 * Rejection sampling + DPO-style preference-pair construction (Rafailov et al.
 * 2023, arXiv:2305.18290; GRPO group-contrast variant). Best-of-N rejection
 * sampling selects winners within a group; pairs require a minimum reward gap
 * and are serialized as JSONL for infra/model-client consumption.
 */
import type { DPOPair, RolloutGroup, RolloutTrajectory } from '../../types.js';
import { DPOPairSchema } from '../../schemas.js';

export interface PairConstructionConfig {
  /** Min reward gap (chosen − rejected). */
  minGap: number;
  /** Max pairs produced per group (1 pair per winner/loser pairing cap). */
  maxPairsPerGroup: number;
  /** Tie-break: prefer token-efficient losers for contrast clarity. */
  preferShortRejected: boolean;
  /** Strategy: same-group contrast (GRPO) or rejection sampling rounds. */
  source: 'rejection-sampling' | 'group-contrast';
}

export const DEFAULT_PAIR_CONFIG: PairConstructionConfig = {
  minGap: 0.3,
  maxPairsPerGroup: 4,
  preferShortRejected: true,
  source: 'group-contrast',
};

export interface ScoredTrajectory {
  readonly trajectory: RolloutTrajectory;
  readonly reward: number;
}

/**
 * Builds preference pairs from one GRPO group: every candidate above the group
 * mean with a sufficient gap to the best below-mean candidate forms a pair.
 * Deterministic ordering (reward desc, then token count asc).
 */
export function buildPairsFromGroup(
  group: RolloutGroup,
  rewards: ReadonlyMap<string, number>,
  config: PairConstructionConfig,
  pairIdPrefix: string,
): DPOPair[] {
  const scored: ScoredTrajectory[] = group.candidates
    .filter((c) => rewards.has(c.trajectoryId))
    .map((c) => ({ trajectory: c, reward: rewards.get(c.trajectoryId) as number }))
    .sort((a, b) =>
      b.reward - a.reward !== 0
        ? b.reward - a.reward
        : a.trajectory.totalTokens - b.trajectory.totalTokens,
    );
  if (scored.length < 2) return [];

  const winners = scored.filter((s) => s.reward > meanOf(scored.map((x) => x.reward)));
  const losers = scored.filter((s) => s.reward <= meanOf(scored.map((x) => x.reward)));
  if (winners.length === 0 || losers.length === 0) return [];

  const orderedLosers = config.preferShortRejected
    ? [...losers].sort((a, b) => a.trajectory.totalTokens - b.trajectory.totalTokens)
    : losers;

  const pairs: DPOPair[] = [];
  for (const winner of winners) {
    for (const loser of orderedLosers) {
      if (pairs.length >= config.maxPairsPerGroup) return pairs;
      if (winner.reward - loser.reward < config.minGap) continue;
      if (winner.trajectory.trajectoryId === loser.trajectory.trajectoryId) continue;
      const pair: DPOPair = {
        pairId: `${pairIdPrefix}:${winner.trajectory.trajectoryId}:${loser.trajectory.trajectoryId}`,
        taskId: group.taskId,
        prompt: extractPrompt(group),
        chosen: sanitizeTurns(winner.trajectory.turns),
        rejected: sanitizeTurns(loser.trajectory.turns),
        chosenReward: winner.reward,
        rejectedReward: loser.reward,
        source: config.source,
      };
      const parsed = DPOPairSchema.safeParse(pair);
      if (!parsed.success) continue; // malformed pair never reaches export
      pairs.push(pair);
    }
  }
  return pairs;
}

/**
 * Rejection sampling over multiple rounds: keep the best-of-N trajectory per
 * round as chosen; the worst completes the pair. Round i uses candidates
 * [i·N, (i+1)·N) of the pool (assumed to be rollout rounds of the same task).
 */
export function buildPairsByRejectionSampling(
  taskId: string,
  prompt: string,
  rounds: readonly ScoredTrajectory[][],
  config: PairConstructionConfig,
  pairIdPrefix: string,
): DPOPair[] {
  const pairs: DPOPair[] = [];
  for (let round = 0; round < rounds.length; round += 1) {
    const pool = [...rounds[round]].sort((a, b) => b.reward - a.reward);
    if (pool.length < 2) continue;
    const best = pool[0];
    const worst = pool[pool.length - 1];
    if (best.reward - worst.reward < config.minGap) continue;
    pairs.push({
      pairId: `${pairIdPrefix}:round${round}:${best.trajectory.trajectoryId}:${worst.trajectory.trajectoryId}`,
      taskId,
      prompt,
      chosen: sanitizeTurns(best.trajectory.turns),
      rejected: sanitizeTurns(worst.trajectory.turns),
      chosenReward: best.reward,
      rejectedReward: worst.reward,
      source: 'rejection-sampling',
    });
    if (pairs.length >= config.maxPairsPerGroup) break;
  }
  return pairs;
}

export function meanOf(xs: readonly number[]): number {
  return xs.length === 0 ? 0 : xs.reduce((a, x) => a + x, 0) / xs.length;
}

/** The effective user prompt for the pair (first user turn). */
function extractPrompt(group: RolloutGroup): string {
  for (const c of group.candidates) {
    const user = c.turns.find((t) => t.role === 'user');
    if (user !== undefined) return user.content;
  }
  return group.taskId;
}

/** Strips per-token logprobs (export payloads stay compact & portable). */
function sanitizeTurns(turns: readonly RolloutTrajectory['turns'][number][]): typeof turns {
  return turns.map((t) => ({ ...t, tokenLogprobs: undefined }));
}
