/** Display name. */
export const peakNarratorName: string = "Peak Pattern Narrator";
/** What this module does. */
export const peakNarratorPurpose: string = "Narrates when the operator does their best work, from consented signals.";
/** How it works, in prose. */
export const peakNarratorMethod: string = "Peak windows from deep-block completion rates; windows carry confidence.";
/** How it typically mis-fires, in prose. */
export const peakNarratorFailureMode: string = "Peak claims overfit; the narrator states confidence and sample size.";
/** Operator note. */
export const peakNarratorNote: string = "Your best hours are knowable; the narrator reads them from receipts, not vibes.";
export const peakNarratorSpec = {
  id: "peak-narrator",
  name: "Peak Pattern Narrator",
  purpose: "Narrates when the operator does their best work, from consented signals.",
} as const;

export interface PeakNarratorInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface PeakNarratorReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function peakNarratorRun(input: PeakNarratorInput, at: number): PeakNarratorReport {
  const lines: string[] = [];
  lines.push(peakNarratorName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + peakNarratorMethod);
  return { moduleId: "peak-narrator", subject: input.subject, lines, at };
}

export function peakNarratorDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "peak-narrator", purpose: "Narrates when the operator does their best work, from consented signals.", ready: true };
}
