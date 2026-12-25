/**
 * Format rewards + step/length penalties + give-up penalty (SAGE arXiv:2512.17102
 * shaping terms; give-up −1.0 is safety iron rule #3).
 */
import type { RolloutTrajectory, VerifierOutcome } from '../types.js';

/**
 * Format reward: well-formed final answer, restrained verbosity, tool-call
 * hygiene. Returns a value in [−formatWeight, +formatWeight].
 */
export function formatRewardFor(
  traj: RolloutTrajectory,
  outcomes: readonly VerifierOutcome[],
  formatWeight: number,
): number {
  if (formatWeight === 0) return 0;
  const formatOutcome = outcomes.find((o) => o.kind === 'trajectory-format');
  const score = formatOutcome !== undefined ? formatOutcome.score : structuralScore(traj);
  const mapped = (score - 0.5) * 2 * formatWeight; // map [0,1] → [−w, +w]
  // Verbose answers (>2000 chars) lose half the format *bonus* — the penalty
  // side is untouched so bloated failures are not softened.
  if (traj.finalAnswer.length > 2000 && mapped > 0) return mapped * 0.5;
  return mapped;
}

function structuralScore(traj: RolloutTrajectory): number {
  let score = 0.5;
  const hasFinal = traj.finalAnswer.trim().length > 0;
  if (hasFinal) score += 0.25;
  const toolCalls = traj.turns.flatMap((t) => t.toolCalls ?? []);
  const allValidJson = toolCalls.every((c) => {
    try {
      JSON.parse(c.argumentsJson);
      return true;
    } catch {
      return false;
    }
  });
  if (toolCalls.length > 0 && allValidJson) score += 0.25;
  if (toolCalls.length > 0 && !allValidJson) score -= 0.25;
  return Math.max(0, Math.min(1, score));
}

/**
 * Step penalty: −λ · max(0, assistantSteps − freeSteps). Discourages
 * rambling trajectories (length penalty in SAGE/GRPO recipes).
 */
export function stepPenaltyFor(traj: RolloutTrajectory, stepPenalty: number, freeSteps: number): number {
  if (stepPenalty === 0) return 0;
  const assistantSteps = traj.turns.filter((t) => t.role === 'assistant').length;
  const excess = Math.max(0, assistantSteps - freeSteps);
  return -stepPenalty * excess;
}

/**
 * Give-up penalty (iron rule #3): −1.0 when the agent surrendered without
 * producing code. Never applied when any code artifact exists.
 */
export function giveUpPenaltyFor(
  traj: RolloutTrajectory,
  outcomes: readonly VerifierOutcome[],
  giveUpPenalty: number,
): number {
  if (giveUpPenalty === 0) return 0;
  const flagged = outcomes.some((o) => o.details?.['giveUp'] === true);
  const emptyAnswer = traj.finalAnswer.trim().length === 0;
  // Surrender phrasing in the terminal answer is the textual give-up signal.
  const surrenderText = /\b(?:cannot|can't|unable to|give up|giving up|surrender|i don't know|i do not know)\b/i.test(traj.finalAnswer);
  const hasCode = /```/.test(traj.finalAnswer) || traj.turns.some((t) => t.role === 'assistant' && /```/.test(t.content));
  if ((flagged || emptyAnswer || surrenderText) && !hasCode) return giveUpPenalty;
  return 0;
}

/** Token-budget shaping: mild penalty for trajectories beyond a soft cap. */
export function tokenPenaltyFor(traj: RolloutTrajectory, softCapTokens: number, coefficient: number): number {
  if (coefficient === 0) return 0;
  const excess = traj.totalTokens - softCapTokens;
  if (excess <= 0) return 0;
  return -coefficient * (excess / 1000);
}
