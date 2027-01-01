/** Display name. */
export const stopRuleName: string = "Stop Rule Planner";
/** What this planner module does. */
export const stopRulePurpose: string = "Plans the stop conditions before the first query runs.";
/** How it works, in prose. */
export const stopRuleMethod: string = "Stop when: coverage satisfied, budget spent, or returns diminish for two rounds.";
/** How it typically mis-fires, in prose. */
export const stopRuleFailureMode: string = "Stopping early is polite; stopping late is expensive; the plan makes the rule explicit up front.";
/** Operator note. */
export const stopRuleNote: string = "Research needs an exit as much as an entrance; write the exit first.";
export const stopRuleSpec = {
  id: "stop-rule",
  name: "Stop Rule Planner",
  purpose: "Plans the stop conditions before the first query runs.",
} as const;

export interface StopRuleInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface StopRuleReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function stopRuleRun(input: StopRuleInput, at: number): StopRuleReport {
  const lines: string[] = [];
  lines.push(stopRuleName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + stopRuleMethod);
  return { moduleId: "stop-rule", lines, at };
}

export function stopRuleDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "stop-rule", purpose: "Plans the stop conditions before the first query runs.", ready: true };
}
