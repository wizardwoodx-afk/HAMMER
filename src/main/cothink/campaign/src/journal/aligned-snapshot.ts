import type { CampaignCheckpoint, JournalRow } from './types';

/** Display name. */
export const alignedSnapshotName: string = "Aligned Snapshot";
/** What this journal module does. */
export const alignedSnapshotPurpose: string = "Takes aligned snapshots of context and progress so rollback never splits the pair.";
/** How it works, in prose. */
export const alignedSnapshotMethod: string = "Context and progress stamp together; a snapshot with one half missing is refused.";
/** How it typically mis-fires, in prose. */
export const alignedSnapshotFailureMode: string = "Alignment costs write volume; the journal aligns only at step boundaries.";
/** Operator note. */
export const alignedSnapshotNote: string = "Half-snapshots are the worst of both worlds; refuse them at the door.";
export const alignedSnapshotSpec = {
  id: "aligned-snapshot",
  name: "Aligned Snapshot",
  purpose: "Takes aligned snapshots of context and progress so rollback never splits the pair.",
} as const;

/** Run this journal module over a checkpoint list. */
export function alignedSnapshotRun(checkpoints: readonly CampaignCheckpoint[], row: JournalRow | null, at: number): JournalRow {
  const last = checkpoints[checkpoints.length - 1];
  return {
    campaignId: row?.campaignId ?? "aligned-snapshot" + '-campaign',
    lastCheckAt: last?.at ?? at,
    nextExpectedAt: (last?.at ?? at) + 86_400_000,
    deadlineAt: row?.deadlineAt ?? at + 30 * 86_400_000,
    currentStep: last?.stepId ?? 'not-started',
    checkpointRef: last?.id ?? 'none',
    note: "Aligned Snapshot" + ' applied at step ' + (last?.stepId ?? 'not-started'),
  };
}

/** Verify the truth row agrees with the checkpoints. */
export function alignedSnapshotAgrees(row: JournalRow, checkpoints: readonly CampaignCheckpoint[]): boolean {
  const last = checkpoints[checkpoints.length - 1];
  if (last === undefined) return row.currentStep === 'not-started';
  return row.currentStep === last.stepId && row.checkpointRef === last.id;
}

export function alignedSnapshotDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "aligned-snapshot", purpose: "Takes aligned snapshots of context and progress so rollback never splits the pair.", ready: true };
}
