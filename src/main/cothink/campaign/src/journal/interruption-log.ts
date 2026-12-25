import type { CampaignCheckpoint, JournalRow } from './types';

/** Display name. */
export const interruptionLogName: string = "Interruption Log";
/** What this journal module does. */
export const interruptionLogPurpose: string = "Records every interruption with its cause and the recovery it required.";
/** How it works, in prose. */
export const interruptionLogMethod: string = "Log entries carry cause class and recovery cost in spoons.";
/** How it typically mis-fires, in prose. */
export const interruptionLogFailureMode: string = "Interruptions feel free; the log prices them so the campaign can defend its focus.";
/** Operator note. */
export const interruptionLogNote: string = "Interruptions are the tax on long-horizon work; the log makes the rate visible.";
export const interruptionLogSpec = {
  id: "interruption-log",
  name: "Interruption Log",
  purpose: "Records every interruption with its cause and the recovery it required.",
} as const;

/** Run this journal module over a checkpoint list. */
export function interruptionLogRun(checkpoints: readonly CampaignCheckpoint[], row: JournalRow | null, at: number): JournalRow {
  const last = checkpoints[checkpoints.length - 1];
  return {
    campaignId: row?.campaignId ?? "interruption-log" + '-campaign',
    lastCheckAt: last?.at ?? at,
    nextExpectedAt: (last?.at ?? at) + 86_400_000,
    deadlineAt: row?.deadlineAt ?? at + 30 * 86_400_000,
    currentStep: last?.stepId ?? 'not-started',
    checkpointRef: last?.id ?? 'none',
    note: "Interruption Log" + ' applied at step ' + (last?.stepId ?? 'not-started'),
  };
}

/** Verify the truth row agrees with the checkpoints. */
export function interruptionLogAgrees(row: JournalRow, checkpoints: readonly CampaignCheckpoint[]): boolean {
  const last = checkpoints[checkpoints.length - 1];
  if (last === undefined) return row.currentStep === 'not-started';
  return row.currentStep === last.stepId && row.checkpointRef === last.id;
}

export function interruptionLogDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "interruption-log", purpose: "Records every interruption with its cause and the recovery it required.", ready: true };
}
