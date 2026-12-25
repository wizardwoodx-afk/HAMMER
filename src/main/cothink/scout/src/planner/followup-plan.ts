/** Display name. */
export const followupPlanName: string = "Followup Planner";
/** What this planner module does. */
export const followupPlanPurpose: string = "Plans the second round from the first round’s gaps.";
/** How it works, in prose. */
export const followupPlanMethod: string = "Gaps, contradictions, and thin evidence each spawn a followup query.";
/** How it typically mis-fires, in prose. */
export const followupPlanFailureMode: string = "Followups can spiral; the plan bounds round two at the round-one size.";
/** Operator note. */
export const followupPlanNote: string = "The second round is where research earns its keep; bound it, but run it.";
export const followupPlanSpec = {
  id: "followup-plan",
  name: "Followup Planner",
  purpose: "Plans the second round from the first round’s gaps.",
} as const;

export interface FollowupPlanInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface FollowupPlanReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function followupPlanRun(input: FollowupPlanInput, at: number): FollowupPlanReport {
  const lines: string[] = [];
  lines.push(followupPlanName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + followupPlanMethod);
  return { moduleId: "followup-plan", lines, at };
}

export function followupPlanDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "followup-plan", purpose: "Plans the second round from the first round’s gaps.", ready: true };
}
