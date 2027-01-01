/** Display name. */
export const gapRecorderName: string = "Gap Recorder";
/** What this ledger module does. */
export const gapRecorderPurpose: string = "Records what could not be gathered: paywalls, misses, and dead ends.";
/** How it works, in prose. */
export const gapRecorderMethod: string = "Gaps carry expected content class and the query that missed.";
/** How it typically mis-fires, in prose. */
export const gapRecorderFailureMode: string = "Gaps feel like failure; recorded gaps are the opposite: known limits.";
/** Operator note. */
export const gapRecorderNote: string = "The ledger’s most honest rows are the gaps; keep them loud.";
export const gapRecorderSpec = {
  id: "gap-recorder",
  name: "Gap Recorder",
  purpose: "Records what could not be gathered: paywalls, misses, and dead ends.",
} as const;

export interface GapRecorderInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface GapRecorderReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function gapRecorderRun(input: GapRecorderInput, at: number): GapRecorderReport {
  const lines: string[] = [];
  lines.push(gapRecorderName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + gapRecorderMethod);
  return { moduleId: "gap-recorder", lines, at };
}

export function gapRecorderDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "gap-recorder", purpose: "Records what could not be gathered: paywalls, misses, and dead ends.", ready: true };
}
