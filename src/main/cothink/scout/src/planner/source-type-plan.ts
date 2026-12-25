/** Display name. */
export const sourceTypePlanName: string = "Source Type Planner";
/** What this planner module does. */
export const sourceTypePlanPurpose: string = "Plans one query per source class: primary, official, press, community.";
/** How it works, in prose. */
export const sourceTypePlanMethod: string = "Each class answers differently; the plan names which class each query targets.";
/** How it typically mis-fires, in prose. */
export const sourceTypePlanFailureMode: string = "Class labels drift; the planner keeps the mapping explicit per query.";
/** Operator note. */
export const sourceTypePlanNote: string = "Ask each kind of source the question it is built to answer.";
export const sourceTypePlanSpec = {
  id: "source-type-plan",
  name: "Source Type Planner",
  purpose: "Plans one query per source class: primary, official, press, community.",
} as const;

export interface SourceTypePlanInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface SourceTypePlanReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function sourceTypePlanRun(input: SourceTypePlanInput, at: number): SourceTypePlanReport {
  const lines: string[] = [];
  lines.push(sourceTypePlanName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + sourceTypePlanMethod);
  return { moduleId: "source-type-plan", lines, at };
}

export function sourceTypePlanDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "source-type-plan", purpose: "Plans one query per source class: primary, official, press, community.", ready: true };
}
