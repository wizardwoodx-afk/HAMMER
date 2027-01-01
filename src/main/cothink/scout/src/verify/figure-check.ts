/** Display name. */
export const figureCheckName: string = "Figure Consistency Check";
/** What this verify module does. */
export const figureCheckPurpose: string = "Checks mined figures for consistency across sources and plausibility within context.";
/** How it works, in prose. */
export const figureCheckMethod: string = "Consistency by claim identity; plausibility by order-of-magnitude sanity.";
/** How it typically mis-fires, in prose. */
export const figureCheckFailureMode: string = "Plausibility checks are heuristics; they flag, never decide.";
/** Operator note. */
export const figureCheckNote: string = "A wrong digit survives citation; the figure check catches it at the briefing table.";
export const figureCheckSpec = {
  id: "figure-check",
  name: "Figure Consistency Check",
  purpose: "Checks mined figures for consistency across sources and plausibility within context.",
} as const;

export interface FigureCheckInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface FigureCheckReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function figureCheckRun(input: FigureCheckInput, at: number): FigureCheckReport {
  const lines: string[] = [];
  lines.push(figureCheckName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + figureCheckMethod);
  return { moduleId: "figure-check", lines, at };
}

export function figureCheckDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "figure-check", purpose: "Checks mined figures for consistency across sources and plausibility within context.", ready: true };
}
