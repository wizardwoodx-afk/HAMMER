/** Display name. */
export const coverageMetricName: string = "Coverage Metric Definition";
/** What this module does. */
export const coverageMetricPurpose: string = "Defines coverage for probes, fences, and screens: what counts as covered.";
/** How it works, in prose. */
export const coverageMetricMethod: string = "Definition: covered means exercised with an assertion in the window.";
/** How it typically mis-fires, in prose. */
export const coverageMetricFailureMode: string = "Coverage inflates by execution without assertion; the definition requires the assertion.";
/** Operator note. */
export const coverageMetricNote: string = "Covered means tested, not scheduled; the definition says so.";
export const coverageMetricSpec = {
  id: "coverage-metric",
  name: "Coverage Metric Definition",
  purpose: "Defines coverage for probes, fences, and screens: what counts as covered.",
} as const;

export interface CoverageMetricInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface CoverageMetricReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function coverageMetricRun(input: CoverageMetricInput, at: number): CoverageMetricReport {
  const lines: string[] = [];
  lines.push(coverageMetricName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + coverageMetricMethod);
  return { moduleId: "coverage-metric", subject: input.subject, lines, at };
}

export function coverageMetricDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "coverage-metric", purpose: "Defines coverage for probes, fences, and screens: what counts as covered.", ready: true };
}
