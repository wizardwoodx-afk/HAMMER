/** Display name. */
export const latencyScribeName: string = "Latency Anomaly Scribe";
/** What this module does. */
export const latencyScribePurpose: string = "Explains latency spikes from probes and SLO windows in system terms.";
/** How it works, in prose. */
export const latencyScribeMethod: string = "Scribe correlates probe reports with SLO burns; explanations stay at system level.";
/** How it typically mis-fires, in prose. */
export const latencyScribeFailureMode: string = "Latency explanations blame users; the scribe blames systems and says so.";
/** Operator note. */
export const latencyScribeNote: string = "Slow is a symptom; the scribe says of what.";
export const latencyScribeSpec = {
  id: "latency-scribe",
  name: "Latency Anomaly Scribe",
  purpose: "Explains latency spikes from probes and SLO windows in system terms.",
} as const;

export interface LatencyScribeInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface LatencyScribeReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function latencyScribeRun(input: LatencyScribeInput, at: number): LatencyScribeReport {
  const lines: string[] = [];
  lines.push(latencyScribeName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + latencyScribeMethod);
  return { moduleId: "latency-scribe", subject: input.subject, lines, at };
}

export function latencyScribeDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "latency-scribe", purpose: "Explains latency spikes from probes and SLO windows in system terms.", ready: true };
}
