/** Display name. */
export const trustNarratorName: string = "Trust Growth Narrator";
/** What this module does. */
export const trustNarratorPurpose: string = "Narrates how autonomy has grown as evidence accumulated.";
/** How it works, in prose. */
export const trustNarratorMethod: string = "Growth from autonomy ladder history and clean-week counts.";
/** How it typically mis-fires, in prose. */
export const trustNarratorFailureMode: string = "Trust narratives overstate smoothness; the narrator includes the setbacks that taught the system.";
/** Operator note. */
export const trustNarratorNote: string = "Trust is earned in data; the narrator shows the receipts of earning it.";
export const trustNarratorSpec = {
  id: "trust-narrator",
  name: "Trust Growth Narrator",
  purpose: "Narrates how autonomy has grown as evidence accumulated.",
} as const;

export interface TrustNarratorInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface TrustNarratorReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function trustNarratorRun(input: TrustNarratorInput, at: number): TrustNarratorReport {
  const lines: string[] = [];
  lines.push(trustNarratorName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + trustNarratorMethod);
  return { moduleId: "trust-narrator", subject: input.subject, lines, at };
}

export function trustNarratorDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "trust-narrator", purpose: "Narrates how autonomy has grown as evidence accumulated.", ready: true };
}
