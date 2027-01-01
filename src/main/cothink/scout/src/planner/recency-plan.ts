/** Display name. */
export const recencyPlanName: string = "Recency Planner";
/** What this planner module does. */
export const recencyPlanPurpose: string = "Plans time-scoped queries when the topic moves fast.";
/** How it works, in prose. */
export const recencyPlanMethod: string = "Sort queries by expected half-life; fast topics get recency-scoped passes first.";
/** How it typically mis-fires, in prose. */
export const recencyPlanFailureMode: string = "Recency scoping misses durable background; the plan pairs every recency pass with one evergreen pass.";
/** Operator note. */
export const recencyPlanNote: string = "For fast topics, when you ask matters as much as what you ask.";
export const recencyPlanSpec = {
  id: "recency-plan",
  name: "Recency Planner",
  purpose: "Plans time-scoped queries when the topic moves fast.",
} as const;

export interface RecencyPlanInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface RecencyPlanReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function recencyPlanRun(input: RecencyPlanInput, at: number): RecencyPlanReport {
  const lines: string[] = [];
  lines.push(recencyPlanName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + recencyPlanMethod);
  return { moduleId: "recency-plan", lines, at };
}

export function recencyPlanDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "recency-plan", purpose: "Plans time-scoped queries when the topic moves fast.", ready: true };
}
