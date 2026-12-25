/** Display name. */
export const scopeTriageName: string = "Scope Triage";
/** What this module does. */
export const scopeTriagePurpose: string = "Re-triages scope after disruption: keep, shrink, or drop per milestone.";
/** How it works, in prose. */
export const scopeTriageMethod: string = "Triage by value-at-stake vs recovery cost; drops get honest farewells.";
/** How it typically mis-fires, in prose. */
export const scopeTriageFailureMode: string = "Drops feel like losses; the module records what the drop buys back.";
/** Operator note. */
export const scopeTriageNote: string = "Disruption is a scope editor; triage decides what the disruption gets to delete.";
export const scopeTriageSpec = {
  id: "scope-triage",
  name: "Scope Triage",
  purpose: "Re-triages scope after disruption: keep, shrink, or drop per milestone.",
} as const;

export interface ScopeTriageInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface ScopeTriageReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function scopeTriageRun(input: ScopeTriageInput, at: number): ScopeTriageReport {
  const lines: string[] = [];
  lines.push("Scope Triage" + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + scopeTriageMethod);
  return { moduleId: "scope-triage", lines, at };
}

export function scopeTriageDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "scope-triage", purpose: "Re-triages scope after disruption: keep, shrink, or drop per milestone.", ready: true };
}
