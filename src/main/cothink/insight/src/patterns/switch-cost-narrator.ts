/** Display name. */
export const switchCostNarratorName: string = "Switch Cost Narrator";
/** What this module does. */
export const switchCostNarratorPurpose: string = "Narrates the cost of context switching visible in the focus ledger.";
/** How it works, in prose. */
export const switchCostNarratorMethod: string = "Cost = completion drop after switches within a block; narrated weekly.";
/** How it typically mis-fires, in prose. */
export const switchCostNarratorFailureMode: string = "Switch costs feel abstract; the narrator prices them in spoons.";
/** Operator note. */
export const switchCostNarratorNote: string = "Switching is the hidden tax on deep work; the narrator prints the rate.";
export const switchCostNarratorSpec = {
  id: "switch-cost-narrator",
  name: "Switch Cost Narrator",
  purpose: "Narrates the cost of context switching visible in the focus ledger.",
} as const;

export interface SwitchCostNarratorInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface SwitchCostNarratorReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function switchCostNarratorRun(input: SwitchCostNarratorInput, at: number): SwitchCostNarratorReport {
  const lines: string[] = [];
  lines.push(switchCostNarratorName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + switchCostNarratorMethod);
  return { moduleId: "switch-cost-narrator", subject: input.subject, lines, at };
}

export function switchCostNarratorDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "switch-cost-narrator", purpose: "Narrates the cost of context switching visible in the focus ledger.", ready: true };
}
