/** Display name. */
export const freshnessMetricName: string = "Freshness Metric Definition";
/** What this module does. */
export const freshnessMetricPurpose: string = "Defines freshness for briefs, memories, and plans with one clock.";
/** How it works, in prose. */
export const freshnessMetricMethod: string = "Definition: half-life classes, clock source, and rendering rules.";
/** How it typically mis-fires, in prose. */
export const freshnessMetricFailureMode: string = "Freshness means different things per surface; the atelier names each meaning.";
/** Operator note. */
export const freshnessMetricNote: string = "Fresh is a promise about time; define the clock before making the promise.";
export const freshnessMetricSpec = {
  id: "freshness-metric",
  name: "Freshness Metric Definition",
  purpose: "Defines freshness for briefs, memories, and plans with one clock.",
} as const;

export interface FreshnessMetricInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface FreshnessMetricReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function freshnessMetricRun(input: FreshnessMetricInput, at: number): FreshnessMetricReport {
  const lines: string[] = [];
  lines.push(freshnessMetricName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + freshnessMetricMethod);
  return { moduleId: "freshness-metric", subject: input.subject, lines, at };
}

export function freshnessMetricDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "freshness-metric", purpose: "Defines freshness for briefs, memories, and plans with one clock.", ready: true };
}
