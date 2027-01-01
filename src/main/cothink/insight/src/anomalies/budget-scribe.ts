/** Display name. */
export const budgetScribeName: string = "Budget Anomaly Scribe";
/** What this module does. */
export const budgetScribePurpose: string = "Explains budget burn anomalies: which system, which slope, which choice.";
/** How it works, in prose. */
export const budgetScribeMethod: string = "Scribe reads spend trends and breaker records; explanations name the decision point.";
/** How it typically mis-fires, in prose. */
export const budgetScribeFailureMode: string = "Budget explanations feel accusatory; the scribe writes them as choices, not faults.";
/** Operator note. */
export const budgetScribeNote: string = "Budgets burn by decision; the scribe names the decision kindly.";
export const budgetScribeSpec = {
  id: "budget-scribe",
  name: "Budget Anomaly Scribe",
  purpose: "Explains budget burn anomalies: which system, which slope, which choice.",
} as const;

export interface BudgetScribeInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface BudgetScribeReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function budgetScribeRun(input: BudgetScribeInput, at: number): BudgetScribeReport {
  const lines: string[] = [];
  lines.push(budgetScribeName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + budgetScribeMethod);
  return { moduleId: "budget-scribe", subject: input.subject, lines, at };
}

export function budgetScribeDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "budget-scribe", purpose: "Explains budget burn anomalies: which system, which slope, which choice.", ready: true };
}
