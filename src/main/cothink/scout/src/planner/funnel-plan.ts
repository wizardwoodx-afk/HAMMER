/** Display name. */
export const funnelPlanName: string = "Funnel Planner";
/** What this planner module does. */
export const funnelPlanPurpose: string = "Plans broad-to-narrow queries so early breadth informs late depth.";
/** How it works, in prose. */
export const funnelPlanMethod: string = "Start wide, read the lay of the land, then narrow by what the wide pass revealed.";
/** How it typically mis-fires, in prose. */
export const funnelPlanFailureMode: string = "Funnels stall at the wide stage; the plan caps breadth passes at two.";
/** Operator note. */
export const funnelPlanNote: string = "Search the perimeter before you commit to a corridor.";
export const funnelPlanSpec = {
  id: "funnel-plan",
  name: "Funnel Planner",
  purpose: "Plans broad-to-narrow queries so early breadth informs late depth.",
} as const;

export interface FunnelPlanInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface FunnelPlanReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function funnelPlanRun(input: FunnelPlanInput, at: number): FunnelPlanReport {
  const lines: string[] = [];
  lines.push(funnelPlanName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + funnelPlanMethod);
  return { moduleId: "funnel-plan", lines, at };
}

export function funnelPlanDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "funnel-plan", purpose: "Plans broad-to-narrow queries so early breadth informs late depth.", ready: true };
}
