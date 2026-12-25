import type { CampaignCheckpoint, JournalRow } from './types';

/** Display name. */
export const rollbackWindowName: string = "Rollback Window";
/** What this journal module does. */
export const rollbackWindowPurpose: string = "Defines how far back a rollback may reach without losing verified work.";
/** How it works, in prose. */
export const rollbackWindowMethod: string = "Rollback stops at the last verified checkpoint; verified work is never rolled back.";
/** How it typically mis-fires, in prose. */
export const rollbackWindowFailureMode: string = "Operators want to rollback further than the window after a bad surprise; the window holds and explains.";
/** Operator note. */
export const rollbackWindowNote: string = "Rollback is a scalpel, not a time machine; the window is the guard.";
export const rollbackWindowSpec = {
  id: "rollback-window",
  name: "Rollback Window",
  purpose: "Defines how far back a rollback may reach without losing verified work.",
} as const;

/** Run this journal module over a checkpoint list. */
export function rollbackWindowRun(checkpoints: readonly CampaignCheckpoint[], row: JournalRow | null, at: number): JournalRow {
  const last = checkpoints[checkpoints.length - 1];
  return {
    campaignId: row?.campaignId ?? "rollback-window" + '-campaign',
    lastCheckAt: last?.at ?? at,
    nextExpectedAt: (last?.at ?? at) + 86_400_000,
    deadlineAt: row?.deadlineAt ?? at + 30 * 86_400_000,
    currentStep: last?.stepId ?? 'not-started',
    checkpointRef: last?.id ?? 'none',
    note: "Rollback Window" + ' applied at step ' + (last?.stepId ?? 'not-started'),
  };
}

/** Verify the truth row agrees with the checkpoints. */
export function rollbackWindowAgrees(row: JournalRow, checkpoints: readonly CampaignCheckpoint[]): boolean {
  const last = checkpoints[checkpoints.length - 1];
  if (last === undefined) return row.currentStep === 'not-started';
  return row.currentStep === last.stepId && row.checkpointRef === last.id;
}

export function rollbackWindowDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "rollback-window", purpose: "Defines how far back a rollback may reach without losing verified work.", ready: true };
}
