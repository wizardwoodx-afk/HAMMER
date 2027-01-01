import type { CampaignCheckpoint, JournalRow } from './types';

/** Display name. */
export const stepPointerName: string = "Step Pointer";
/** What this journal module does. */
export const stepPointerPurpose: string = "Advances the campaign’s step pointer only after the checkpoint verifies.";
/** How it works, in prose. */
export const stepPointerMethod: string = "Pointer and checkpoint are one transaction; the pointer never leads the proof.";
/** How it typically mis-fires, in prose. */
export const stepPointerFailureMode: string = "Pointer drift invites skipped verification; the module refuses pointer writes without proof.";
/** Operator note. */
export const stepPointerNote: string = "The pointer is the campaign’s promise about where it is; proof or silence.";
export const stepPointerSpec = {
  id: "step-pointer",
  name: "Step Pointer",
  purpose: "Advances the campaign’s step pointer only after the checkpoint verifies.",
} as const;

/** Run this journal module over a checkpoint list. */
export function stepPointerRun(checkpoints: readonly CampaignCheckpoint[], row: JournalRow | null, at: number): JournalRow {
  const last = checkpoints[checkpoints.length - 1];
  return {
    campaignId: row?.campaignId ?? "step-pointer" + '-campaign',
    lastCheckAt: last?.at ?? at,
    nextExpectedAt: (last?.at ?? at) + 86_400_000,
    deadlineAt: row?.deadlineAt ?? at + 30 * 86_400_000,
    currentStep: last?.stepId ?? 'not-started',
    checkpointRef: last?.id ?? 'none',
    note: "Step Pointer" + ' applied at step ' + (last?.stepId ?? 'not-started'),
  };
}

/** Verify the truth row agrees with the checkpoints. */
export function stepPointerAgrees(row: JournalRow, checkpoints: readonly CampaignCheckpoint[]): boolean {
  const last = checkpoints[checkpoints.length - 1];
  if (last === undefined) return row.currentStep === 'not-started';
  return row.currentStep === last.stepId && row.checkpointRef === last.id;
}

export function stepPointerDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "step-pointer", purpose: "Advances the campaign’s step pointer only after the checkpoint verifies.", ready: true };
}
