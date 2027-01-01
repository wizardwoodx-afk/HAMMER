/** Display name. */
export const momentumRebuildName: string = "Momentum Rebuild";
/** What this module does. */
export const momentumRebuildPurpose: string = "Rebuilds momentum with one guaranteed win inside two days.";
/** How it works, in prose. */
export const momentumRebuildMethod: string = "Win = smallest finishable leaf with visible value; scheduled first.";
/** How it typically mis-fires, in prose. */
export const momentumRebuildFailureMode: string = "Guaranteed wins can become avoidance; the module caps them at one before real work resumes.";
/** Operator note. */
export const momentumRebuildNote: string = "Momentum is rebuilt by finishing, not by planning; one win, then the real path.";
export const momentumRebuildSpec = {
  id: "momentum-rebuild",
  name: "Momentum Rebuild",
  purpose: "Rebuilds momentum with one guaranteed win inside two days.",
} as const;

export interface MomentumRebuildInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface MomentumRebuildReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function momentumRebuildRun(input: MomentumRebuildInput, at: number): MomentumRebuildReport {
  const lines: string[] = [];
  lines.push("Momentum Rebuild" + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + momentumRebuildMethod);
  return { moduleId: "momentum-rebuild", lines, at };
}

export function momentumRebuildDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "momentum-rebuild", purpose: "Rebuilds momentum with one guaranteed win inside two days.", ready: true };
}
