/** Display name. */
export const premortemPassName: string = "Premortem Pass";
/** What this module does. */
export const premortemPassPurpose: string = "Runs the imagined-failure exercise before the campaign hardens its plan.";
/** How it works, in prose. */
export const premortemPassMethod: string = "Premortem = the campaign failed; list the five most likely causes, assign watchers.";
/** How it typically mis-fires, in prose. */
export const premortemPassFailureMode: string = "Premortems feel morbid; the module times them at plan-freeze, where they are cheapest.";
/** Operator note. */
export const premortemPassNote: string = "The cheapest failure is the imagined one; run it before reality does.";
export const premortemPassSpec = {
  id: "premortem-pass",
  name: "Premortem Pass",
  purpose: "Runs the imagined-failure exercise before the campaign hardens its plan.",
} as const;

export interface PremortemPassInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface PremortemPassReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function premortemPassRun(input: PremortemPassInput, at: number): PremortemPassReport {
  const lines: string[] = [];
  lines.push("Premortem Pass" + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + premortemPassMethod);
  return { moduleId: "premortem-pass", lines, at };
}

export function premortemPassDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "premortem-pass", purpose: "Runs the imagined-failure exercise before the campaign hardens its plan.", ready: true };
}
