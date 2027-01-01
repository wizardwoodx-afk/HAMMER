/** Display name. */
export const spoonsMetricName: string = "Spoon Metric Definition";
/** What this module does. */
export const spoonsMetricPurpose: string = "Defines the spoon metric precisely so every system counts the same way.";
/** How it works, in prose. */
export const spoonsMetricMethod: string = "Definition: unit, scale, measurement rule, and known limits; one canonical text.";
/** How it typically mis-fires, in prose. */
export const spoonsMetricFailureMode: string = "Metric definitions drift per system; the atelier publishes the one true text.";
/** Operator note. */
export const spoonsMetricNote: string = "A metric used twice differently is two metrics; the atelier keeps one.";
export const spoonsMetricSpec = {
  id: "spoons-metric",
  name: "Spoon Metric Definition",
  purpose: "Defines the spoon metric precisely so every system counts the same way.",
} as const;

export interface SpoonsMetricInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface SpoonsMetricReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function spoonsMetricRun(input: SpoonsMetricInput, at: number): SpoonsMetricReport {
  const lines: string[] = [];
  lines.push(spoonsMetricName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + spoonsMetricMethod);
  return { moduleId: "spoons-metric", subject: input.subject, lines, at };
}

export function spoonsMetricDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "spoons-metric", purpose: "Defines the spoon metric precisely so every system counts the same way.", ready: true };
}
