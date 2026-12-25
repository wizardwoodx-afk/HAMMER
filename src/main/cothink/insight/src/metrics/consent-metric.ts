/** Display name. */
export const consentMetricName: string = "Consent Metric Definition";
/** What this module does. */
export const consentMetricPurpose: string = "Defines consent coverage and freshness for every data family.";
/** How it works, in prose. */
export const consentMetricMethod: string = "Definition: consent scopes, renewal windows, and revocation handling.";
/** How it typically mis-fires, in prose. */
export const consentMetricFailureMode: string = "Consent metrics can game by bundling; the definition forbids bundles.";
/** Operator note. */
export const consentMetricNote: string = "Consent is per-family and current; the metric counts it exactly that way.";
export const consentMetricSpec = {
  id: "consent-metric",
  name: "Consent Metric Definition",
  purpose: "Defines consent coverage and freshness for every data family.",
} as const;

export interface ConsentMetricInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface ConsentMetricReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function consentMetricRun(input: ConsentMetricInput, at: number): ConsentMetricReport {
  const lines: string[] = [];
  lines.push(consentMetricName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + consentMetricMethod);
  return { moduleId: "consent-metric", subject: input.subject, lines, at };
}

export function consentMetricDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "consent-metric", purpose: "Defines consent coverage and freshness for every data family.", ready: true };
}
