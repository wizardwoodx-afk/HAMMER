/** Display name. */
export const narrativeNoterName: string = "Narrative Continuity Noter";
/** What this integrate module does. */
export const narrativeNoterPurpose: string = "Appends research milestones to the operator’s narrative arc.";
/** How it works, in prose. */
export const narrativeNoterMethod: string = "Notes are one line per milestone with links to the brief.";
/** How it typically mis-fires, in prose. */
export const narrativeNoterFailureMode: string = "Narrative notes can clutter; the noter appends only milestones, not rounds.";
/** Operator note. */
export const narrativeNoterNote: string = "What you learned shapes the larger story; note it briefly.";
export const narrativeNoterSpec = {
  id: "narrative-noter",
  name: "Narrative Continuity Noter",
  purpose: "Appends research milestones to the operator’s narrative arc.",
} as const;

export interface NarrativeNoterInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface NarrativeNoterReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function narrativeNoterRun(input: NarrativeNoterInput, at: number): NarrativeNoterReport {
  const lines: string[] = [];
  lines.push(narrativeNoterName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + narrativeNoterMethod);
  return { moduleId: "narrative-noter", lines, at };
}

export function narrativeNoterDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "narrative-noter", purpose: "Appends research milestones to the operator’s narrative arc.", ready: true };
}
