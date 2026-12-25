/** Display name. */
export const eveningRecapName: string = "Evening Recap Composer";
/** What this module does. */
export const eveningRecapPurpose: string = "Composes the evening recap: what moved, what stalled, what tomorrow inherits.";
/** How it works, in prose. */
export const eveningRecapMethod: string = "Recap carries the day’s receipts and tomorrow’s handoff card.";
/** How it typically mis-fires, in prose. */
export const eveningRecapFailureMode: string = "Recaps become guilt lists; the composer reports movement, not virtue.";
/** Operator note. */
export const eveningRecapNote: string = "The evening recap is a handoff to tomorrow-you; write it kindly.";
export const eveningRecapSpec = {
  id: "evening-recap",
  name: "Evening Recap Composer",
  purpose: "Composes the evening recap: what moved, what stalled, what tomorrow inherits.",
} as const;

export interface EveningRecapInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface EveningRecapReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function eveningRecapRun(input: EveningRecapInput, at: number): EveningRecapReport {
  const lines: string[] = [];
  lines.push(eveningRecapName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + eveningRecapMethod);
  return { moduleId: "evening-recap", subject: input.subject, lines, at };
}

export function eveningRecapDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "evening-recap", purpose: "Composes the evening recap: what moved, what stalled, what tomorrow inherits.", ready: true };
}
