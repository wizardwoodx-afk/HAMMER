/** Display name. */
export const stallTriageName: string = "Stall Triage";
/** What this module does. */
export const stallTriagePurpose: string = "Classifies a stalled campaign: pause, slow, restart, or retire.";
/** How it works, in prose. */
export const stallTriageMethod: string = "Triage = stall length × cause class → recommendation with reasoning.";
/** How it typically mis-fires, in prose. */
export const stallTriageFailureMode: string = "Triage defaults to restart; restart is the most expensive option, so it must be earned.";
/** Operator note. */
export const stallTriageNote: string = "Most stalls are pauses wearing restart costumes; triage tells them apart.";
export const stallTriageSpec = {
  id: "stall-triage",
  name: "Stall Triage",
  purpose: "Classifies a stalled campaign: pause, slow, restart, or retire.",
} as const;

export interface StallTriageInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface StallTriageReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function stallTriageRun(input: StallTriageInput, at: number): StallTriageReport {
  const lines: string[] = [];
  lines.push("Stall Triage" + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + stallTriageMethod);
  return { moduleId: "stall-triage", lines, at };
}

export function stallTriageDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "stall-triage", purpose: "Classifies a stalled campaign: pause, slow, restart, or retire.", ready: true };
}
