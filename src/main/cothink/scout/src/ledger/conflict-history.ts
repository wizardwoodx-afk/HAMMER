/** Display name. */
export const conflictHistoryName: string = "Source Conflict History";
/** What this ledger module does. */
export const conflictHistoryPurpose: string = "Keeps per-source disagreement history across briefs.";
/** How it works, in prose. */
export const conflictHistoryMethod: string = "History informs quality scoring; frequently-contradicted sources drop a band.";
/** How it typically mis-fires, in prose. */
export const conflictHistoryFailureMode: string = "History biases against minority-correct sources; the note distinguishes contradiction from error.";
/** Operator note. */
export const conflictHistoryNote: string = "A source’s track record is evidence about the next brief; keep it, read it carefully.";
export const conflictHistorySpec = {
  id: "conflict-history",
  name: "Source Conflict History",
  purpose: "Keeps per-source disagreement history across briefs.",
} as const;

export interface ConflictHistoryInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface ConflictHistoryReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function conflictHistoryRun(input: ConflictHistoryInput, at: number): ConflictHistoryReport {
  const lines: string[] = [];
  lines.push(conflictHistoryName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + conflictHistoryMethod);
  return { moduleId: "conflict-history", lines, at };
}

export function conflictHistoryDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "conflict-history", purpose: "Keeps per-source disagreement history across briefs.", ready: true };
}
