/** Display name. */
export const unknownLedgerName: string = "Unknown Ledger";
/** What this module does. */
export const unknownLedgerPurpose: string = "Tracks what the campaign does not know, with the experiment that would resolve it.";
/** How it works, in prose. */
export const unknownLedgerMethod: string = "Unknowns carry their resolving experiment and its cost.";
/** How it typically mis-fires, in prose. */
export const unknownLedgerFailureMode: string = "Unknowns hide in confident language; the ledger requires the word unknown to map to a test.";
/** Operator note. */
export const unknownLedgerNote: string = "Named unknowns are assets; unnamed ones are ambushes.";
export const unknownLedgerSpec = {
  id: "unknown-ledger",
  name: "Unknown Ledger",
  purpose: "Tracks what the campaign does not know, with the experiment that would resolve it.",
} as const;

export interface UnknownLedgerInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface UnknownLedgerReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function unknownLedgerRun(input: UnknownLedgerInput, at: number): UnknownLedgerReport {
  const lines: string[] = [];
  lines.push("Unknown Ledger" + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + unknownLedgerMethod);
  return { moduleId: "unknown-ledger", lines, at };
}

export function unknownLedgerDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "unknown-ledger", purpose: "Tracks what the campaign does not know, with the experiment that would resolve it.", ready: true };
}
