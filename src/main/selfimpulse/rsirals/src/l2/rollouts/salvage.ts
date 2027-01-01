/**
 * Partial-trajectory salvage: converts timeout/aborted/model-error trajectories
 * into usable training data by extracting the best intermediate answer, marking
 * status 'salvaged', and truncating dangling tool turns (SAGE arXiv:2512.17102
 * rollout hygiene; GRPO group integrity requires comparable candidates).
 */
import type { RolloutTrajectory, RolloutTurn, TrajectoryStatus } from '../types.js';

export interface SalvageConfig {
  /** Truncate the transcript to at most this many turns. */
  readonly maxTurns: number;
  /** Accept salvage only when at least this many assistant turns exist. */
  readonly minAssistantTurns: number;
  /** Strip dangling tool-call turns (assistant toolCalls without tool result). */
  readonly stripDanglingToolTurns: true;
}

export const DEFAULT_SALVAGE_CONFIG: SalvageConfig = {
  maxTurns: 64,
  minAssistantTurns: 1,
  stripDanglingToolTurns: true,
};

/** Statuses eligible for salvage. */
const SALVAGEABLE: readonly TrajectoryStatus[] = ['timeout', 'aborted', 'model-error', 'budget-exceeded'];

export function isSalvageable(status: TrajectoryStatus): boolean {
  return SALVAGEABLE.includes(status);
}

/** Last meaningful assistant text (ignores surrender phrasings). */
export function extractBestIntermediateAnswer(turns: readonly RolloutTurn[]): string {
  const surrender = /\b(?:cannot|can't|unable to|give up|giving up|surrender|i don't know)\b/i;
  const assistantTexts = turns
    .filter((t) => t.role === 'assistant' && t.content.trim().length > 0 && (t.toolCalls === undefined || t.toolCalls.length === 0))
    .map((t) => t.content.trim());
  for (let i = assistantTexts.length - 1; i >= 0; i -= 1) {
    if (!surrender.test(assistantTexts[i])) return assistantTexts[i];
  }
  return assistantTexts[assistantTexts.length - 1] ?? '';
}

/** Removes assistant tool-call turns whose tool result never arrived. */
export function stripDanglingToolTurns(turns: readonly RolloutTurn[]): RolloutTurn[] {
  const answeredToolCallIds = new Set(turns.filter((t) => t.role === 'tool').map((t) => t.toolCallId));
  const kept: RolloutTurn[] = [];
  for (const t of turns) {
    if (t.role === 'assistant' && t.toolCalls !== undefined && t.toolCalls.length > 0) {
      const answered = t.toolCalls.every((c) => answeredToolCallIds.has(c.id));
      if (!answered) {
        // Keep the reasoning text but drop the unanswered tool-call blocks.
        kept.push({ ...t, toolCalls: undefined, toolCallId: undefined });
        continue;
      }
    }
    kept.push(t);
  }
  return kept;
}

export interface SalvageReport {
  readonly salvaged: boolean;
  readonly reason: string;
  readonly trajectory: RolloutTrajectory;
}

/**
 * Attempts salvage of a failed trajectory. Returns the original trajectory
 * unchanged when it is not salvageable or lacks enough substance.
 */
export function salvageTrajectory(
  traj: RolloutTrajectory,
  config: SalvageConfig = DEFAULT_SALVAGE_CONFIG,
): SalvageReport {
  if (!isSalvageable(traj.status)) {
    return { salvaged: false, reason: `status ${traj.status} is not salvageable`, trajectory: traj };
  }
  let turns = config.stripDanglingToolTurns ? stripDanglingToolTurns(traj.turns) : [...traj.turns];
  if (turns.length > config.maxTurns) turns = turns.slice(0, config.maxTurns);
  const assistantTurns = turns.filter((t) => t.role === 'assistant').length;
  if (assistantTurns < config.minAssistantTurns) {
    return { salvaged: false, reason: `only ${assistantTurns} assistant turns — insufficient substance`, trajectory: traj };
  }
  const answer = extractBestIntermediateAnswer(turns);
  if (answer.trim().length === 0) {
    return { salvaged: false, reason: 'no intermediate answer text found', trajectory: traj };
  }
  const salvaged: RolloutTrajectory = {
    ...traj,
    status: 'salvaged',
    turns,
    finalAnswer: answer,
    errorMessage: `salvaged from ${traj.status}: ${traj.errorMessage ?? 'no error detail'}`,
  };
  return { salvaged: true, reason: `salvaged ${assistantTurns} assistant turns from ${traj.status}`, trajectory: salvaged };
}

/** Salvages a whole group; keeps non-salvageable candidates as-is so the group stays intact. */
export function salvageGroup(
  candidates: readonly RolloutTrajectory[],
  config: SalvageConfig = DEFAULT_SALVAGE_CONFIG,
): { trajectories: RolloutTrajectory[]; salvagedCount: number; skipped: number } {
  const trajectories: RolloutTrajectory[] = [];
  let salvagedCount = 0;
  let skipped = 0;
  for (const c of candidates) {
    const report = salvageTrajectory(c, config);
    if (report.salvaged) salvagedCount += 1;
    else if (isSalvageable(c.status)) skipped += 1;
    trajectories.push(report.trajectory);
  }
  return { trajectories, salvagedCount, skipped };
}
