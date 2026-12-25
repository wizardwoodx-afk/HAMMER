import type { CampaignCheckpoint, JournalRow } from './types';

/** Display name. */
export const stepCheckpointName: string = "Step Checkpoint";
/** What this journal module does. */
export const stepCheckpointPurpose: string = "Writes one checkpoint per finished step with enough context to resume cold.";
/** How it works, in prose. */
export const stepCheckpointMethod: string = "Checkpoint = step id, state snapshot hash, one-line resume note.";
/** How it typically mis-fires, in prose. */
export const stepCheckpointFailureMode: string = "Notes written at completion describe the past, not the resumption; the pattern forces resume-first phrasing.";
/** Operator note. */
export const stepCheckpointNote: string = "The future reader is the point; write for the person who wakes up mid-campaign.";
export const stepCheckpointSpec = {
  id: "step-checkpoint",
  name: "Step Checkpoint",
  purpose: "Writes one checkpoint per finished step with enough context to resume cold.",
} as const;

/** Run this journal module over a checkpoint list. */
export function stepCheckpointRun(checkpoints: readonly CampaignCheckpoint[], row: JournalRow | null, at: number): JournalRow {
  const last = checkpoints[checkpoints.length - 1];
  return {
    campaignId: row?.campaignId ?? "step-checkpoint" + '-campaign',
    lastCheckAt: last?.at ?? at,
    nextExpectedAt: (last?.at ?? at) + 86_400_000,
    deadlineAt: row?.deadlineAt ?? at + 30 * 86_400_000,
    currentStep: last?.stepId ?? 'not-started',
    checkpointRef: last?.id ?? 'none',
    note: "Step Checkpoint" + ' applied at step ' + (last?.stepId ?? 'not-started'),
  };
}

/** Verify the truth row agrees with the checkpoints. */
export function stepCheckpointAgrees(row: JournalRow, checkpoints: readonly CampaignCheckpoint[]): boolean {
  const last = checkpoints[checkpoints.length - 1];
  if (last === undefined) return row.currentStep === 'not-started';
  return row.currentStep === last.stepId && row.checkpointRef === last.id;
}

export function stepCheckpointDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "step-checkpoint", purpose: "Writes one checkpoint per finished step with enough context to resume cold.", ready: true };
}
