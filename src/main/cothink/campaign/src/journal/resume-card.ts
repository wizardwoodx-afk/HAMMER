import type { CampaignCheckpoint, JournalRow } from './types';

/** Display name. */
export const resumeCardName: string = "Resume Card";
/** What this journal module does. */
export const resumeCardPurpose: string = "Renders the one card a resuming operator needs: where we are, what is next, what changed.";
/** How it works, in prose. */
export const resumeCardMethod: string = "Card = position, next step, open risks, last checkpoint link.";
/** How it typically mis-fires, in prose. */
export const resumeCardFailureMode: string = "Cards go stale between sessions; the card regenerates from the journal on every open.";
/** Operator note. */
export const resumeCardNote: string = "Resuming is harder than starting; the card exists so it is not.";
export const resumeCardSpec = {
  id: "resume-card",
  name: "Resume Card",
  purpose: "Renders the one card a resuming operator needs: where we are, what is next, what changed.",
} as const;

/** Run this journal module over a checkpoint list. */
export function resumeCardRun(checkpoints: readonly CampaignCheckpoint[], row: JournalRow | null, at: number): JournalRow {
  const last = checkpoints[checkpoints.length - 1];
  return {
    campaignId: row?.campaignId ?? "resume-card" + '-campaign',
    lastCheckAt: last?.at ?? at,
    nextExpectedAt: (last?.at ?? at) + 86_400_000,
    deadlineAt: row?.deadlineAt ?? at + 30 * 86_400_000,
    currentStep: last?.stepId ?? 'not-started',
    checkpointRef: last?.id ?? 'none',
    note: "Resume Card" + ' applied at step ' + (last?.stepId ?? 'not-started'),
  };
}

/** Verify the truth row agrees with the checkpoints. */
export function resumeCardAgrees(row: JournalRow, checkpoints: readonly CampaignCheckpoint[]): boolean {
  const last = checkpoints[checkpoints.length - 1];
  if (last === undefined) return row.currentStep === 'not-started';
  return row.currentStep === last.stepId && row.checkpointRef === last.id;
}

export function resumeCardDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "resume-card", purpose: "Renders the one card a resuming operator needs: where we are, what is next, what changed.", ready: true };
}
