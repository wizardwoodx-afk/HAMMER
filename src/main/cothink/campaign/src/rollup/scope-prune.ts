/** Display name. */
export const scopePruneName: string = "Scope Prune";
/** What this module does. */
export const scopePrunePurpose: string = "Proposes the smallest scope cut that restores pace health, named and priced.";
/** How it works, in prose. */
export const scopePruneMethod: string = "Prune candidates ranked by spoons saved per value lost; the module proposes, operator disposes.";
/** How it typically mis-fires, in prose. */
export const scopePruneFailureMode: string = "Pruning feels like failure; the module frames it as steering, with receipts.";
/** Operator note. */
export const scopePruneNote: string = "Cutting scope early is steering; cutting late is crashing.";
export const scopePruneSpec = {
  id: "scope-prune",
  name: "Scope Prune",
  purpose: "Proposes the smallest scope cut that restores pace health, named and priced.",
} as const;

export interface ScopePruneInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface ScopePruneReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function scopePruneRun(input: ScopePruneInput, at: number): ScopePruneReport {
  const lines: string[] = [];
  lines.push("Scope Prune" + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + scopePruneMethod);
  return { moduleId: "scope-prune", lines, at };
}

export function scopePruneDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "scope-prune", purpose: "Proposes the smallest scope cut that restores pace health, named and priced.", ready: true };
}
