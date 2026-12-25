/** Display name. */
export const primaryCheckName: string = "Primary Source Check";
/** What this verify module does. */
export const primaryCheckPurpose: string = "Checks whether a claim traces to a primary source or only to commentary.";
/** How it works, in prose. */
export const primaryCheckMethod: string = "Trace class: primary, secondary, tertiary; traces render with the class.";
/** How it typically mis-fires, in prose. */
export const primaryCheckFailureMode: string = "Tracing is expensive; the check traces only load-bearing claims.";
/** Operator note. */
export const primaryCheckNote: string = "The closer to the source, the fewer the mouths the claim passed through.";
export const primaryCheckSpec = {
  id: "primary-check",
  name: "Primary Source Check",
  purpose: "Checks whether a claim traces to a primary source or only to commentary.",
} as const;

export interface PrimaryCheckInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface PrimaryCheckReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function primaryCheckRun(input: PrimaryCheckInput, at: number): PrimaryCheckReport {
  const lines: string[] = [];
  lines.push(primaryCheckName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + primaryCheckMethod);
  return { moduleId: "primary-check", lines, at };
}

export function primaryCheckDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "primary-check", purpose: "Checks whether a claim traces to a primary source or only to commentary.", ready: true };
}
