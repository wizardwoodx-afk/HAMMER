/** Display name. */
export const contrarianPlanName: string = "Contrarian Planner";
/** What this planner module does. */
export const contrarianPlanPurpose: string = "Plans a deliberate pass against the emerging consensus to test it.";
/** How it works, in prose. */
export const contrarianPlanMethod: string = "After the first synthesis, query for disagreement and edge cases on purpose.";
/** How it typically mis-fires, in prose. */
export const contrarianPlanFailureMode: string = "Contrarian passes feel wasteful; they are the cheapest insurance research buys.";
/** Operator note. */
export const contrarianPlanNote: string = "The answer you did not search for is the one that surprises you.";
export const contrarianPlanSpec = {
  id: "contrarian-plan",
  name: "Contrarian Planner",
  purpose: "Plans a deliberate pass against the emerging consensus to test it.",
} as const;

export interface ContrarianPlanInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface ContrarianPlanReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function contrarianPlanRun(input: ContrarianPlanInput, at: number): ContrarianPlanReport {
  const lines: string[] = [];
  lines.push(contrarianPlanName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + contrarianPlanMethod);
  return { moduleId: "contrarian-plan", lines, at };
}

export function contrarianPlanDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "contrarian-plan", purpose: "Plans a deliberate pass against the emerging consensus to test it.", ready: true };
}
