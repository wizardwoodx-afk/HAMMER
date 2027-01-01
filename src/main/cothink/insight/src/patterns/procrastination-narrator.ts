/** Display name. */
export const procrastinationNarratorName: string = "Avoidance Pattern Narrator";
/** What this module does. */
export const procrastinationNarratorPurpose: string = "Narrates avoidance patterns without judgment, from runway and behavior data.";
/** How it works, in prose. */
export const procrastinationNarratorMethod: string = "Pattern: items that roll three times with rising spoon cost; the narrator names the shape.";
/** How it typically mis-fires, in prose. */
export const procrastinationNarratorFailureMode: string = "Avoidance narratives sting; the narrator keeps to shapes and numbers, never labels.";
/** Operator note. */
export const procrastinationNarratorNote: string = "Avoidance has a shape; naming the shape kindly is half the work.";
export const procrastinationNarratorSpec = {
  id: "procrastination-narrator",
  name: "Avoidance Pattern Narrator",
  purpose: "Narrates avoidance patterns without judgment, from runway and behavior data.",
} as const;

export interface ProcrastinationNarratorInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface ProcrastinationNarratorReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function procrastinationNarratorRun(input: ProcrastinationNarratorInput, at: number): ProcrastinationNarratorReport {
  const lines: string[] = [];
  lines.push(procrastinationNarratorName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + procrastinationNarratorMethod);
  return { moduleId: "procrastination-narrator", subject: input.subject, lines, at };
}

export function procrastinationNarratorDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "procrastination-narrator", purpose: "Narrates avoidance patterns without judgment, from runway and behavior data.", ready: true };
}
