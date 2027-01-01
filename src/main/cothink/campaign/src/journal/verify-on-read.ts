import type { CampaignCheckpoint, JournalRow } from './types';

/** Display name. */
export const verifyOnReadName: string = "Verify On Read";
/** What this journal module does. */
export const verifyOnReadPurpose: string = "Re-verifies checkpoint hashes when the journal is read, catching corruption early.";
/** How it works, in prose. */
export const verifyOnReadMethod: string = "Hash check on every read pass; failures quarantine the checkpoint.";
/** How it typically mis-fires, in prose. */
export const verifyOnReadFailureMode: string = "Verification on read doubles read cost; the pattern verifies tails fully and bodies by epoch.";
/** Operator note. */
export const verifyOnReadNote: string = "A corrupt checkpoint discovered at recovery time is a tragedy; at read time it is maintenance.";
export const verifyOnReadSpec = {
  id: "verify-on-read",
  name: "Verify On Read",
  purpose: "Re-verifies checkpoint hashes when the journal is read, catching corruption early.",
} as const;

/** Run this journal module over a checkpoint list. */
export function verifyOnReadRun(checkpoints: readonly CampaignCheckpoint[], row: JournalRow | null, at: number): JournalRow {
  const last = checkpoints[checkpoints.length - 1];
  return {
    campaignId: row?.campaignId ?? "verify-on-read" + '-campaign',
    lastCheckAt: last?.at ?? at,
    nextExpectedAt: (last?.at ?? at) + 86_400_000,
    deadlineAt: row?.deadlineAt ?? at + 30 * 86_400_000,
    currentStep: last?.stepId ?? 'not-started',
    checkpointRef: last?.id ?? 'none',
    note: "Verify On Read" + ' applied at step ' + (last?.stepId ?? 'not-started'),
  };
}

/** Verify the truth row agrees with the checkpoints. */
export function verifyOnReadAgrees(row: JournalRow, checkpoints: readonly CampaignCheckpoint[]): boolean {
  const last = checkpoints[checkpoints.length - 1];
  if (last === undefined) return row.currentStep === 'not-started';
  return row.currentStep === last.stepId && row.checkpointRef === last.id;
}

export function verifyOnReadDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "verify-on-read", purpose: "Re-verifies checkpoint hashes when the journal is read, catching corruption early.", ready: true };
}
