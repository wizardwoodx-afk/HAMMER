/** Display name. */
export const quantPlanName: string = "Quantitative Planner";
/** What this planner module does. */
export const quantPlanPurpose: string = "Plans queries aimed at numbers: prices, counts, dates, and thresholds.";
/** How it works, in prose. */
export const quantPlanMethod: string = "Number-shaped queries run against data-heavy sources first.";
/** How it typically mis-fires, in prose. */
export const quantPlanFailureMode: string = "Numbers without dates are traps; every quant query carries a time scope.";
/** Operator note. */
export const quantPlanNote: string = "Research without numbers is vibes with citations.";
export const quantPlanSpec = {
  id: "quant-plan",
  name: "Quantitative Planner",
  purpose: "Plans queries aimed at numbers: prices, counts, dates, and thresholds.",
} as const;

export interface QuantPlanInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface QuantPlanReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function quantPlanRun(input: QuantPlanInput, at: number): QuantPlanReport {
  const lines: string[] = [];
  lines.push(quantPlanName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + quantPlanMethod);
  return { moduleId: "quant-plan", lines, at };
}

export function quantPlanDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "quant-plan", purpose: "Plans queries aimed at numbers: prices, counts, dates, and thresholds.", ready: true };
}
