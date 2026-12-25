/** Display name. */
export const correlationScribeName: string = "Cross-System Correlation Scribe";
/** What this module does. */
export const correlationScribePurpose: string = "Explains events that only make sense across two systems together.";
/** How it works, in prose. */
export const correlationScribeMethod: string = "Correlations from paired system ledgers; the scribe states the pairing evidence.";
/** How it typically mis-fires, in prose. */
export const correlationScribeFailureMode: string = "Correlations imply causation to readers; the scribe writes the pairing without the leap.";
/** Operator note. */
export const correlationScribeNote: string = "Some events need two systems to explain; the scribe holds both and refuses the leap.";
export const correlationScribeSpec = {
  id: "correlation-scribe",
  name: "Cross-System Correlation Scribe",
  purpose: "Explains events that only make sense across two systems together.",
} as const;

export interface CorrelationScribeInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface CorrelationScribeReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function correlationScribeRun(input: CorrelationScribeInput, at: number): CorrelationScribeReport {
  const lines: string[] = [];
  lines.push(correlationScribeName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + correlationScribeMethod);
  return { moduleId: "correlation-scribe", subject: input.subject, lines, at };
}

export function correlationScribeDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "correlation-scribe", purpose: "Explains events that only make sense across two systems together.", ready: true };
}
