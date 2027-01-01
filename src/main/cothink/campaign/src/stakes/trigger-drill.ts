/** Display name. */
export const triggerDrillName: string = "Trigger Drill";
/** What this module does. */
export const triggerDrillPurpose: string = "Drills the pre-agreed responses so they fire without debate when triggers hit.";
/** How it works, in prose. */
export const triggerDrillMethod: string = "Drill = simulate trigger, verify response fires, time the debate.";
/** How it typically mis-fires, in prose. */
export const triggerDrillFailureMode: string = "Drilled responses still stall on human hesitation; the drill measures the hesitation.";
/** Operator note. */
export const triggerDrillNote: string = "A response that must be invented mid-crisis is a response that will be late.";
export const triggerDrillSpec = {
  id: "trigger-drill",
  name: "Trigger Drill",
  purpose: "Drills the pre-agreed responses so they fire without debate when triggers hit.",
} as const;

export interface TriggerDrillInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface TriggerDrillReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function triggerDrillRun(input: TriggerDrillInput, at: number): TriggerDrillReport {
  const lines: string[] = [];
  lines.push("Trigger Drill" + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + triggerDrillMethod);
  return { moduleId: "trigger-drill", lines, at };
}

export function triggerDrillDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "trigger-drill", purpose: "Drills the pre-agreed responses so they fire without debate when triggers hit.", ready: true };
}
