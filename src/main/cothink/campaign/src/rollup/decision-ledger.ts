/** Display name. */
export const decisionLedgerName: string = "Decision Ledger";
/** What this module does. */
export const decisionLedgerPurpose: string = "Keeps the campaign’s decision history with the reasoning that was current at the time.";
/** How it works, in prose. */
export const decisionLedgerMethod: string = "Ledger entries: decision, date, reasoning, and what would change the mind.";
/** How it typically mis-fires, in prose. */
export const decisionLedgerFailureMode: string = "Decisions get re-litigated without context; the ledger preserves the why of record.";
/** Operator note. */
export const decisionLedgerNote: string = "Future-you will disagree; the ledger tells them what past-you knew.";
export const decisionLedgerSpec = {
  id: "decision-ledger",
  name: "Decision Ledger",
  purpose: "Keeps the campaign’s decision history with the reasoning that was current at the time.",
} as const;

export interface DecisionLedgerInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface DecisionLedgerReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function decisionLedgerRun(input: DecisionLedgerInput, at: number): DecisionLedgerReport {
  const lines: string[] = [];
  lines.push("Decision Ledger" + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + decisionLedgerMethod);
  return { moduleId: "decision-ledger", lines, at };
}

export function decisionLedgerDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "decision-ledger", purpose: "Keeps the campaign’s decision history with the reasoning that was current at the time.", ready: true };
}
