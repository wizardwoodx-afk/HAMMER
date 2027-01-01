/**
 * Hindsight task relabeling for the curriculum: failed attempts on hard tasks
 * are re-described as (easier) hindsight tasks whose goal the trajectory
 * actually achieved, so replay data from failures still teaches goal-directed
 * behavior (Hindsight Experience Replay, Andrychowicz et al. 2017,
 * arXiv:1707.01495, adapted from goals to task prompts).
 */
import type { RolloutTask, RolloutTrajectory } from '../types.js';

export interface HindsightConfig {
  /** Max hindsight tasks generated per failed trajectory. */
  readonly maxPerTrajectory: number;
  /** Verifier id assigned to relabeled tasks (must exist in the registry). */
  readonly verifierId: string;
  /** Difficulty prior for relabeled tasks (they achieved it ⇒ near-solvable). */
  readonly difficultyPrior: number;
  /** Domain tag for relabeled tasks. */
  readonly domain: string;
}

export const DEFAULT_HINDSIGHT_CONFIG: HindsightConfig = {
  maxPerTrajectory: 1,
  verifierId: 'task-success-hindsight',
  difficultyPrior: 0.3,
  domain: 'hindsight',
};

export interface HindsightCandidate {
  readonly sourceTrajectoryId: string;
  readonly originalTaskId: string;
  readonly relabeledTask: RolloutTask;
  /** Extracted achieved-answer snippet that justifies the relabeling. */
  readonly achievedAnswer: string;
}

/**
 * Extracts the "achieved" content of a failed trajectory: the final
 * non-surrender assistant claim, used as the hindsight goal description.
 */
export function extractAchievedContent(traj: RolloutTrajectory): string | undefined {
  const surrender = /\b(?:cannot|can't|unable to|give up|giving up|surrender|i don't know)\b/i;
  const candidates = traj.turns
    .filter((t) => t.role === 'assistant' && t.content.trim().length > 0)
    .map((t) => t.content.trim())
    .filter((c) => !surrender.test(c));
  const chosen = candidates[candidates.length - 1];
  if (chosen === undefined) return undefined;
  // Hindsight tasks need a crisp, self-contained goal; cap the excerpt.
  return chosen.length > 300 ? `${chosen.slice(0, 300)}…` : chosen;
}

/** Derives the hindsight prompt: "You previously produced X while trying Y." */
export function hindsightPrompt(originalPrompt: string, achieved: string): string {
  const orig = originalPrompt.trim().slice(0, 200);
  return [
    `Original goal (not required here): ${orig}`,
    `You actually produced: ${achieved}`,
    'Answer the achieved goal precisely and completely.',
  ].join('\n');
}

/**
 * Relabels failed trajectories as hindsight tasks. Returns one candidate per
 * trajectory (bounded by maxPerTrajectory); trajectories with no achieved
 * content are skipped (nothing to teach from).
 */
export function relabelFailures(
  trajectories: readonly { trajectory: RolloutTrajectory; task: RolloutTask; succeeded: boolean }[],
  config: HindsightConfig = DEFAULT_HINDSIGHT_CONFIG,
): HindsightCandidate[] {
  const out: HindsightCandidate[] = [];
  for (const { trajectory, task, succeeded } of trajectories) {
    if (out.length >= config.maxPerTrajectory * trajectories.length) break;
    if (succeeded) continue;
    const achieved = extractAchievedContent(trajectory);
    if (achieved === undefined) continue;
    out.push({
      sourceTrajectoryId: trajectory.trajectoryId,
      originalTaskId: task.id,
      relabeledTask: {
        id: `hindsight-${trajectory.trajectoryId}`,
        prompt: hindsightPrompt(task.prompt, achieved),
        domain: config.domain,
        // Achieved content ⇒ the policy already solved it once: near-solvable prior.
        difficulty: config.difficultyPrior,
        verifierId: config.verifierId,
        metadata: {
          hindsightOf: task.id,
          sourceTrajectory: trajectory.trajectoryId,
          relabeling: 'hindsight-experience-replay',
        },
      },
      achievedAnswer: achieved,
    });
  }
  return out.slice(0, config.maxPerTrajectory * trajectories.length);
}

/**
 * Registers hindsight tasks with a TaskStats-style tracker: relabeled tasks
 * enter the curriculum pool with their prior so band sampling can pick them up.
 */
export function mergeIntoPool(pool: readonly RolloutTask[], candidates: readonly HindsightCandidate[]): RolloutTask[] {
  const known = new Set(pool.map((t) => t.id));
  const additions = candidates.map((c) => c.relabeledTask).filter((t) => !known.has(t.id));
  return [...pool, ...additions];
}
