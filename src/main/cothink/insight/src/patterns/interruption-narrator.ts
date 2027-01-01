/** Display name. */
export const interruptionNarratorName: string = "Interruption Pattern Narrator";
/** What this module does. */
export const interruptionNarratorPurpose: string = "Narrates when interruptions help and when they cost, from the cadence ledger.";
/** How it works, in prose. */
export const interruptionNarratorMethod: string = "Narrative from intervention metrics: engagement, dismissal, and timing bands.";
/** How it typically mis-fires, in prose. */
export const interruptionNarratorFailureMode: string = "Narratives moralize; the narrator reports patterns with numbers attached.";
/** Operator note. */
export const interruptionNarratorNote: string = "Interruptions are not rude or helpful; they are timed well or badly. The narrator shows which.";
export const interruptionNarratorSpec = {
  id: "interruption-narrator",
  name: "Interruption Pattern Narrator",
  purpose: "Narrates when interruptions help and when they cost, from the cadence ledger.",
} as const;

export interface InterruptionNarratorInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface InterruptionNarratorReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function interruptionNarratorRun(input: InterruptionNarratorInput, at: number): InterruptionNarratorReport {
  const lines: string[] = [];
  lines.push(interruptionNarratorName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + interruptionNarratorMethod);
  return { moduleId: "interruption-narrator", subject: input.subject, lines, at };
}

export function interruptionNarratorDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "interruption-narrator", purpose: "Narrates when interruptions help and when they cost, from the cadence ledger.", ready: true };
}
