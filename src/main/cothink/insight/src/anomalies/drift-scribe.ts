/** Display name. */
export const driftScribeName: string = "Model Drift Scribe";
/** What this module does. */
export const driftScribePurpose: string = "Explains behavior-model drift: what the engine unlearned and why.";
/** How it works, in prose. */
export const driftScribeMethod: string = "Scribe reads behavior tracker diffs across model updates; drift is described, not hidden.";
/** How it typically mis-fires, in prose. */
export const driftScribeFailureMode: string = "Drift explanations erode trust; the scribe states what changed and what is being re-learned.";
/** Operator note. */
export const driftScribeNote: string = "Models forget politely; the scribe says what they forgot.";
export const driftScribeSpec = {
  id: "drift-scribe",
  name: "Model Drift Scribe",
  purpose: "Explains behavior-model drift: what the engine unlearned and why.",
} as const;

export interface DriftScribeInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface DriftScribeReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function driftScribeRun(input: DriftScribeInput, at: number): DriftScribeReport {
  const lines: string[] = [];
  lines.push(driftScribeName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + driftScribeMethod);
  return { moduleId: "drift-scribe", subject: input.subject, lines, at };
}

export function driftScribeDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "drift-scribe", purpose: "Explains behavior-model drift: what the engine unlearned and why.", ready: true };
}
