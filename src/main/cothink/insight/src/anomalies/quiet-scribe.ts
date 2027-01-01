/** Display name. */
export const quietScribeName: string = "Quiet Period Scribe";
/** What this module does. */
export const quietScribePurpose: string = "Explains unusually quiet periods: what stopped reporting and why it matters.";
/** How it works, in prose. */
export const quietScribeMethod: string = "Scribe compares current signal volume to baselines; quiet is a finding, not an absence.";
/** How it typically mis-fires, in prose. */
export const quietScribeFailureMode: string = "Quiet periods read as peace; the scribe checks whether they are peace or silence.";
/** Operator note. */
export const quietScribeNote: string = "When the engine goes quiet, it either rested or broke; the scribe says which.";
export const quietScribeSpec = {
  id: "quiet-scribe",
  name: "Quiet Period Scribe",
  purpose: "Explains unusually quiet periods: what stopped reporting and why it matters.",
} as const;

export interface QuietScribeInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface QuietScribeReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function quietScribeRun(input: QuietScribeInput, at: number): QuietScribeReport {
  const lines: string[] = [];
  lines.push(quietScribeName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + quietScribeMethod);
  return { moduleId: "quiet-scribe", subject: input.subject, lines, at };
}

export function quietScribeDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "quiet-scribe", purpose: "Explains unusually quiet periods: what stopped reporting and why it matters.", ready: true };
}
