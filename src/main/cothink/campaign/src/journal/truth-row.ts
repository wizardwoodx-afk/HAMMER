import type { CampaignCheckpoint, JournalRow } from './types';

/** Display name. */
export const truthRowName: string = "Truth Row";
/** What this journal module does. */
export const truthRowPurpose: string = "Maintains the one-row-per-campaign truth table: last check, next expected, deadline, current step, checkpoint link.";
/** How it works, in prose. */
export const truthRowMethod: string = "Six fixed fields, updated atomically at every checkpoint; the row is the campaign’s pulse.";
/** How it typically mis-fires, in prose. */
export const truthRowFailureMode: string = "The row drifts from reality when updates bypass checkpoints; writes only happen at checkpoint time.";
/** Operator note. */
export const truthRowNote: string = "One row of truth beats a folder of hope; this module keeps the row true.";
export const truthRowSpec = {
  id: "truth-row",
  name: "Truth Row",
  purpose: "Maintains the one-row-per-campaign truth table: last check, next expected, deadline, current step, checkpoint link.",
} as const;

/** Run this journal module over a checkpoint list. */
export function truthRowRun(checkpoints: readonly CampaignCheckpoint[], row: JournalRow | null, at: number): JournalRow {
  const last = checkpoints[checkpoints.length - 1];
  return {
    campaignId: row?.campaignId ?? "truth-row" + '-campaign',
    lastCheckAt: last?.at ?? at,
    nextExpectedAt: (last?.at ?? at) + 86_400_000,
    deadlineAt: row?.deadlineAt ?? at + 30 * 86_400_000,
    currentStep: last?.stepId ?? 'not-started',
    checkpointRef: last?.id ?? 'none',
    note: "Truth Row" + ' applied at step ' + (last?.stepId ?? 'not-started'),
  };
}

/** Verify the truth row agrees with the checkpoints. */
export function truthRowAgrees(row: JournalRow, checkpoints: readonly CampaignCheckpoint[]): boolean {
  const last = checkpoints[checkpoints.length - 1];
  if (last === undefined) return row.currentStep === 'not-started';
  return row.currentStep === last.stepId && row.checkpointRef === last.id;
}

export function truthRowDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "truth-row", purpose: "Maintains the one-row-per-campaign truth table: last check, next expected, deadline, current step, checkpoint link.", ready: true };
}
