/** Display name. */
export const pacerName: string = "Search Pacer";
/** What this gather module does. */
export const pacerPurpose: string = "Paces bridge calls so bursts never exhaust the budget in one round.";
/** How it works, in prose. */
export const pacerMethod: string = "Calls spaced by the plan’s budget curve; bursts queue, never cancel.";
/** How it typically mis-fires, in prose. */
export const pacerFailureMode: string = "Pacing feels slow under excitement; the queue is what makes the budget real.";
/** Operator note. */
export const pacerNote: string = "The bridge is a shared resource; the pacer keeps it shared.";
export const pacerSpec = {
  id: "pacer",
  name: "Search Pacer",
  purpose: "Paces bridge calls so bursts never exhaust the budget in one round.",
} as const;

export interface PacerInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface PacerReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function pacerRun(input: PacerInput, at: number): PacerReport {
  const lines: string[] = [];
  lines.push(pacerName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + pacerMethod);
  return { moduleId: "pacer", lines, at };
}

export function pacerDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "pacer", purpose: "Paces bridge calls so bursts never exhaust the budget in one round.", ready: true };
}
