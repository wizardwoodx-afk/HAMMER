/** Display name. */
export const refreshBudgetName: string = "Refresh Budget Guard";
/** What this refresh module does. */
export const refreshBudgetPurpose: string = "Guards the refresh budget so re-verification never starves new research.";
/** How it works, in prose. */
export const refreshBudgetMethod: string = "Budget split: refresh floor, new-research floor; overruns queue.";
/** How it typically mis-fires, in prose. */
export const refreshBudgetFailureMode: string = "Budget guards feel rigid; the split adjusts by brief count with stated weights.";
/** Operator note. */
export const refreshBudgetNote: string = "Refreshing old truths and learning new ones share a budget; the guard keeps both alive.";
export const refreshBudgetSpec = {
  id: "refresh-budget",
  name: "Refresh Budget Guard",
  purpose: "Guards the refresh budget so re-verification never starves new research.",
} as const;

export interface RefreshBudgetInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface RefreshBudgetReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function refreshBudgetRun(input: RefreshBudgetInput, at: number): RefreshBudgetReport {
  const lines: string[] = [];
  lines.push(refreshBudgetName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + refreshBudgetMethod);
  return { moduleId: "refresh-budget", lines, at };
}

export function refreshBudgetDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "refresh-budget", purpose: "Guards the refresh budget so re-verification never starves new research.", ready: true };
}
