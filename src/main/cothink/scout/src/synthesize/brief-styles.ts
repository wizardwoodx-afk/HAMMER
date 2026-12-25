/** Display name. */
export const briefStylesName: string = "Brief Style Adapter";
/** What this synthesize module does. */
export const briefStylesPurpose: string = "Adapts the brief’s voice to the operator’s reading style.";
/** How it works, in prose. */
export const briefStylesMethod: string = "Style adaptation uses the behavior voice model; depth and length adjust per lens.";
/** How it typically mis-fires, in prose. */
export const briefStylesFailureMode: string = "Style adaptation can soften content; the adapter changes form, never findings.";
/** Operator note. */
export const briefStylesNote: string = "The same facts can be told many ways; the findings never change with the telling.";
export const briefStylesSpec = {
  id: "brief-styles",
  name: "Brief Style Adapter",
  purpose: "Adapts the brief’s voice to the operator’s reading style.",
} as const;

export interface BriefStylesInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface BriefStylesReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function briefStylesRun(input: BriefStylesInput, at: number): BriefStylesReport {
  const lines: string[] = [];
  lines.push(briefStylesName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + briefStylesMethod);
  return { moduleId: "brief-styles", lines, at };
}

export function briefStylesDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "brief-styles", purpose: "Adapts the brief’s voice to the operator’s reading style.", ready: true };
}
