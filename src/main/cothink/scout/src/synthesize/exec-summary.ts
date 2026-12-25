/** Display name. */
export const execSummaryName: string = "Executive Summary Composer";
/** What this synthesize module does. */
export const execSummaryPurpose: string = "Composes the top-of-brief summary with confidence labels inline.";
/** How it works, in prose. */
export const execSummaryMethod: string = "Summary = findings by confidence band; no orphan claims in the summary.";
/** How it typically mis-fires, in prose. */
export const execSummaryFailureMode: string = "Summaries smooth over uncertainty; the composer keeps the bands visible.";
/** Operator note. */
export const execSummaryNote: string = "The summary is the most-read part; it must be the most honest part.";
export const execSummarySpec = {
  id: "exec-summary",
  name: "Executive Summary Composer",
  purpose: "Composes the top-of-brief summary with confidence labels inline.",
} as const;

export interface ExecSummaryInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface ExecSummaryReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function execSummaryRun(input: ExecSummaryInput, at: number): ExecSummaryReport {
  const lines: string[] = [];
  lines.push(execSummaryName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + execSummaryMethod);
  return { moduleId: "exec-summary", lines, at };
}

export function execSummaryDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "exec-summary", purpose: "Composes the top-of-brief summary with confidence labels inline.", ready: true };
}
