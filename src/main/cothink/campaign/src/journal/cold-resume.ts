import type { CampaignCheckpoint, JournalRow } from './types';

/** Display name. */
export const coldResumeName: string = "Cold Resume";
/** What this journal module does. */
export const coldResumePurpose: string = "Rehearses resuming the campaign from journal alone, with no session memory.";
/** How it works, in prose. */
export const coldResumeMethod: string = "Cold resume reads only the truth row and the last checkpoint; anything else is a bug.";
/** How it typically mis-fires, in prose. */
export const coldResumeFailureMode: string = "Cold reveals missing context the warm path hides; the pattern runs cold before declaring durability.";
/** Operator note. */
export const coldResumeNote: string = "Durability is proven cold or claimed warm; this module insists on cold.";
export const coldResumeSpec = {
  id: "cold-resume",
  name: "Cold Resume",
  purpose: "Rehearses resuming the campaign from journal alone, with no session memory.",
} as const;

/** Run this journal module over a checkpoint list. */
export function coldResumeRun(checkpoints: readonly CampaignCheckpoint[], row: JournalRow | null, at: number): JournalRow {
  const last = checkpoints[checkpoints.length - 1];
  return {
    campaignId: row?.campaignId ?? "cold-resume" + '-campaign',
    lastCheckAt: last?.at ?? at,
    nextExpectedAt: (last?.at ?? at) + 86_400_000,
    deadlineAt: row?.deadlineAt ?? at + 30 * 86_400_000,
    currentStep: last?.stepId ?? 'not-started',
    checkpointRef: last?.id ?? 'none',
    note: "Cold Resume" + ' applied at step ' + (last?.stepId ?? 'not-started'),
  };
}

/** Verify the truth row agrees with the checkpoints. */
export function coldResumeAgrees(row: JournalRow, checkpoints: readonly CampaignCheckpoint[]): boolean {
  const last = checkpoints[checkpoints.length - 1];
  if (last === undefined) return row.currentStep === 'not-started';
  return row.currentStep === last.stepId && row.checkpointRef === last.id;
}

export function coldResumeDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "cold-resume", purpose: "Rehearses resuming the campaign from journal alone, with no session memory.", ready: true };
}
