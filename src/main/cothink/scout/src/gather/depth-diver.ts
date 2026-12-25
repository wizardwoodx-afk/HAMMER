/** Display name. */
export const depthDiverName: string = "Depth Diver";
/** What this gather module does. */
export const depthDiverPurpose: string = "Follows promising sources one level deeper: their references and citations.";
/** How it works, in prose. */
export const depthDiverMethod: string = "Follow references only for sources that scored high on first read.";
/** How it typically mis-fires, in prose. */
export const depthDiverFailureMode: string = "Depth diving can leave the topic; the diver carries the brief on every hop.";
/** Operator note. */
export const depthDiverNote: string = "Good sources point at better sources; follow the pointers when the source earned it.";
export const depthDiverSpec = {
  id: "depth-diver",
  name: "Depth Diver",
  purpose: "Follows promising sources one level deeper: their references and citations.",
} as const;

export interface DepthDiverInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface DepthDiverReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function depthDiverRun(input: DepthDiverInput, at: number): DepthDiverReport {
  const lines: string[] = [];
  lines.push(depthDiverName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + depthDiverMethod);
  return { moduleId: "depth-diver", lines, at };
}

export function depthDiverDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "depth-diver", purpose: "Follows promising sources one level deeper: their references and citations.", ready: true };
}
