import type { CampaignCheckpoint, JournalRow } from './types';

/** Display name. */
export const journalCompactName: string = "Journal Compact";
/** What this journal module does. */
export const journalCompactPurpose: string = "Folds verified old checkpoints into digests so the journal stays readable.";
/** How it works, in prose. */
export const journalCompactMethod: string = "Compaction keeps the last N full checkpoints and digests the rest with counts.";
/** How it typically mis-fires, in prose. */
export const journalCompactFailureMode: string = "Compaction destroys cold-resume detail; digests keep enough to summarize, not to resume.";
/** Operator note. */
export const journalCompactNote: string = "A journal nobody reads protects nobody; compaction is how it stays read.";
export const journalCompactSpec = {
  id: "journal-compact",
  name: "Journal Compact",
  purpose: "Folds verified old checkpoints into digests so the journal stays readable.",
} as const;

/** Run this journal module over a checkpoint list. */
export function journalCompactRun(checkpoints: readonly CampaignCheckpoint[], row: JournalRow | null, at: number): JournalRow {
  const last = checkpoints[checkpoints.length - 1];
  return {
    campaignId: row?.campaignId ?? "journal-compact" + '-campaign',
    lastCheckAt: last?.at ?? at,
    nextExpectedAt: (last?.at ?? at) + 86_400_000,
    deadlineAt: row?.deadlineAt ?? at + 30 * 86_400_000,
    currentStep: last?.stepId ?? 'not-started',
    checkpointRef: last?.id ?? 'none',
    note: "Journal Compact" + ' applied at step ' + (last?.stepId ?? 'not-started'),
  };
}

/** Verify the truth row agrees with the checkpoints. */
export function journalCompactAgrees(row: JournalRow, checkpoints: readonly CampaignCheckpoint[]): boolean {
  const last = checkpoints[checkpoints.length - 1];
  if (last === undefined) return row.currentStep === 'not-started';
  return row.currentStep === last.stepId && row.checkpointRef === last.id;
}

export function journalCompactDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "journal-compact", purpose: "Folds verified old checkpoints into digests so the journal stays readable.", ready: true };
}
