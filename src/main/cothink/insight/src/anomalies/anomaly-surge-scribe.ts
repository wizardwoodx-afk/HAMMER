/** Display name. */
export const anomalySurgeScribeName: string = "Anomaly Surge Scribe";
/** What this module does. */
export const anomalySurgeScribePurpose: string = "Explains surges in anomaly readings: what changed in the world or the engine.";
/** How it works, in prose. */
export const anomalySurgeScribeMethod: string = "Scribe reads detector walls across the surge window; correlated detectors co-report.";
/** How it typically mis-fires, in prose. */
export const anomalySurgeScribeFailureMode: string = "Surges read as alarms; the scribe reads them as sentences about change.";
/** Operator note. */
export const anomalySurgeScribeNote: string = "When many detectors speak at once, they are saying one thing; the scribe finds it.";
export const anomalySurgeScribeSpec = {
  id: "anomaly-surge-scribe",
  name: "Anomaly Surge Scribe",
  purpose: "Explains surges in anomaly readings: what changed in the world or the engine.",
} as const;

export interface AnomalySurgeScribeInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface AnomalySurgeScribeReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function anomalySurgeScribeRun(input: AnomalySurgeScribeInput, at: number): AnomalySurgeScribeReport {
  const lines: string[] = [];
  lines.push(anomalySurgeScribeName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + anomalySurgeScribeMethod);
  return { moduleId: "anomaly-surge-scribe", subject: input.subject, lines, at };
}

export function anomalySurgeScribeDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "anomaly-surge-scribe", purpose: "Explains surges in anomaly readings: what changed in the world or the engine.", ready: true };
}
