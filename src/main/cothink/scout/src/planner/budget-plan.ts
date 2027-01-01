/** Display name. */
export const budgetPlanName: string = "Budget Planner";
/** What this planner module does. */
export const budgetPlanPurpose: string = "Allocates the search budget across facets by value-per-spoon.";
/** How it works, in prose. */
export const budgetPlanMethod: string = "High-value facets get budget first; the allocation is visible before running.";
/** How it typically mis-fires, in prose. */
export const budgetPlanFailureMode: string = "Allocations feel bureaucratic; they exist so the last facet is not starved.";
/** Operator note. */
export const budgetPlanNote: string = "A budget is how research respects both truth and time.";
export const budgetPlanSpec = {
  id: "budget-plan",
  name: "Budget Planner",
  purpose: "Allocates the search budget across facets by value-per-spoon.",
} as const;

export interface BudgetPlanInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface BudgetPlanReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function budgetPlanRun(input: BudgetPlanInput, at: number): BudgetPlanReport {
  const lines: string[] = [];
  lines.push(budgetPlanName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + budgetPlanMethod);
  return { moduleId: "budget-plan", lines, at };
}

export function budgetPlanDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "budget-plan", purpose: "Allocates the search budget across facets by value-per-spoon.", ready: true };
}
