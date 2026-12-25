/** Display name. */
export const interventionMetricName: string = "Intervention Metric Definition";
/** What this module does. */
export const interventionMetricPurpose: string = "Defines the three intervention measures: missed, unnecessary, unauthorized.";
/** How it works, in prose. */
export const interventionMetricMethod: string = "Definition: each measure’s trigger, window, and counting rule.";
/** How it typically mis-fires, in prose. */
export const interventionMetricFailureMode: string = "The three measures blur in practice; the atelier keeps their edges crisp.";
/** Operator note. */
export const interventionMetricNote: string = "Interruptions, misses, and oversteps are different failures; measure them separately.";
export const interventionMetricSpec = {
  id: "intervention-metric",
  name: "Intervention Metric Definition",
  purpose: "Defines the three intervention measures: missed, unnecessary, unauthorized.",
} as const;

export interface InterventionMetricInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface InterventionMetricReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function interventionMetricRun(input: InterventionMetricInput, at: number): InterventionMetricReport {
  const lines: string[] = [];
  lines.push(interventionMetricName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + interventionMetricMethod);
  return { moduleId: "intervention-metric", subject: input.subject, lines, at };
}

export function interventionMetricDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "intervention-metric", purpose: "Defines the three intervention measures: missed, unnecessary, unauthorized.", ready: true };
}
