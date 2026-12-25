/** Display name. */
export const milestoneCloseName: string = "Milestone Close";
/** What this module does. */
export const milestoneClosePurpose: string = "Closes milestones with receipts: what shipped, what learned, what carries.";
/** How it works, in prose. */
export const milestoneCloseMethod: string = "Close requires a receipt line per open question the milestone raised.";
/** How it typically mis-fires, in prose. */
export const milestoneCloseFailureMode: string = "Closes become checkbox rituals; the receipt requirement keeps them honest.";
/** Operator note. */
export const milestoneCloseNote: string = "Closed milestones answer questions; unclosed ones keep asking them quietly.";
export const milestoneCloseSpec = {
  id: "milestone-close",
  name: "Milestone Close",
  purpose: "Closes milestones with receipts: what shipped, what learned, what carries.",
} as const;

export interface MilestoneCloseInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface MilestoneCloseReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function milestoneCloseRun(input: MilestoneCloseInput, at: number): MilestoneCloseReport {
  const lines: string[] = [];
  lines.push("Milestone Close" + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + milestoneCloseMethod);
  return { moduleId: "milestone-close", lines, at };
}

export function milestoneCloseDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "milestone-close", purpose: "Closes milestones with receipts: what shipped, what learned, what carries.", ready: true };
}
