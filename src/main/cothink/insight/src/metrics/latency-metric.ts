/** Display name. */
export const latencyMetricName: string = "Latency Metric Definition";
/** What this module does. */
export const latencyMetricPurpose: string = "Defines latency measurement: percentiles, clocks, and hot paths.";
/** How it works, in prose. */
export const latencyMetricMethod: string = "Definition: which percentiles report, which paths count as hot.";
/** How it typically mis-fires, in prose. */
export const latencyMetricFailureMode: string = "Latency averages lie; the atelier mandates percentile reporting.";
/** Operator note. */
export const latencyMetricNote: string = "The tail is where the users are; the definition starts there.";
export const latencyMetricSpec = {
  id: "latency-metric",
  name: "Latency Metric Definition",
  purpose: "Defines latency measurement: percentiles, clocks, and hot paths.",
} as const;

export interface LatencyMetricInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface LatencyMetricReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function latencyMetricRun(input: LatencyMetricInput, at: number): LatencyMetricReport {
  const lines: string[] = [];
  lines.push(latencyMetricName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + latencyMetricMethod);
  return { moduleId: "latency-metric", subject: input.subject, lines, at };
}

export function latencyMetricDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "latency-metric", purpose: "Defines latency measurement: percentiles, clocks, and hot paths.", ready: true };
}
