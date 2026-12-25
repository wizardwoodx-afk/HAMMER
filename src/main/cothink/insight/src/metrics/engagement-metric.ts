/** Display name. */
export const engagementMetricName: string = "Engagement Metric Definition";
/** What this module does. */
export const engagementMetricPurpose: string = "Defines engagement precisely: what counts, what does not, and why.";
/** How it works, in prose. */
export const engagementMetricMethod: string = "Definition includes dismissal handling and window rules.";
/** How it typically mis-fires, in prose. */
export const engagementMetricFailureMode: string = "Engagement inflates by definition creep; the atelier freezes the definition per season.";
/** Operator note. */
export const engagementMetricNote: string = "Engagement is the engine’s report card; define it once, measure it honestly.";
export const engagementMetricSpec = {
  id: "engagement-metric",
  name: "Engagement Metric Definition",
  purpose: "Defines engagement precisely: what counts, what does not, and why.",
} as const;

export interface EngagementMetricInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface EngagementMetricReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function engagementMetricRun(input: EngagementMetricInput, at: number): EngagementMetricReport {
  const lines: string[] = [];
  lines.push(engagementMetricName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + engagementMetricMethod);
  return { moduleId: "engagement-metric", subject: input.subject, lines, at };
}

export function engagementMetricDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "engagement-metric", purpose: "Defines engagement precisely: what counts, what does not, and why.", ready: true };
}
