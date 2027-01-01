/** Display name. */
export const pursuitLinkerName: string = "Pursuit Linker";
/** What this integrate module does. */
export const pursuitLinkerPurpose: string = "Links briefs to the pursuits they serve and updates their evidence.";
/** How it works, in prose. */
export const pursuitLinkerMethod: string = "Pursuit records gain evidence rows per brief round.";
/** How it typically mis-fires, in prose. */
export const pursuitLinkerFailureMode: string = "Linking can overreach; the linker links only pursuits the brief names or implies.";
/** Operator note. */
export const pursuitLinkerNote: string = "Research in a vacuum is trivia; the linker ties it to the goals that asked.";
export const pursuitLinkerSpec = {
  id: "pursuit-linker",
  name: "Pursuit Linker",
  purpose: "Links briefs to the pursuits they serve and updates their evidence.",
} as const;

export interface PursuitLinkerInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface PursuitLinkerReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function pursuitLinkerRun(input: PursuitLinkerInput, at: number): PursuitLinkerReport {
  const lines: string[] = [];
  lines.push(pursuitLinkerName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + pursuitLinkerMethod);
  return { moduleId: "pursuit-linker", lines, at };
}

export function pursuitLinkerDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "pursuit-linker", purpose: "Links briefs to the pursuits they serve and updates their evidence.", ready: true };
}
