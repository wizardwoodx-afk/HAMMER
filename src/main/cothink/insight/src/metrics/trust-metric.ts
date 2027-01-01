/** Display name. */
export const trustMetricName: string = "Trust Metric Definition";
/** What this module does. */
export const trustMetricPurpose: string = "Defines the autonomy-trust metric: evidence classes and thresholds.";
/** How it works, in prose. */
export const trustMetricMethod: string = "Definition: clean weeks, incident discounts, and graduation rules.";
/** How it typically mis-fires, in prose. */
export const trustMetricFailureMode: string = "Trust metrics feel judgmental; the atelier writes them as arithmetic, not opinion.";
/** Operator note. */
export const trustMetricNote: string = "Trust is a number with a biography; the definition is the biography.";
export const trustMetricSpec = {
  id: "trust-metric",
  name: "Trust Metric Definition",
  purpose: "Defines the autonomy-trust metric: evidence classes and thresholds.",
} as const;

export interface TrustMetricInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface TrustMetricReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function trustMetricRun(input: TrustMetricInput, at: number): TrustMetricReport {
  const lines: string[] = [];
  lines.push(trustMetricName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + trustMetricMethod);
  return { moduleId: "trust-metric", subject: input.subject, lines, at };
}

export function trustMetricDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "trust-metric", purpose: "Defines the autonomy-trust metric: evidence classes and thresholds.", ready: true };
}
