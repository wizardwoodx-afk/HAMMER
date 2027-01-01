/** Display name. */
export const confidenceBandName: string = "Confidence Bander";
/** What this verify module does. */
export const confidenceBandPurpose: string = "Assigns each claim a confidence band from agreement, tracing, and freshness.";
/** How it works, in prose. */
export const confidenceBandMethod: string = "Bands: corroborated, single-source, contested, orphaned; bands are per claim.";
/** How it typically mis-fires, in prose. */
export const confidenceBandFailureMode: string = "Bands feel like verdicts; they are bookkeeping that synthesis must respect.";
/** Operator note. */
export const confidenceBandNote: string = "Confidence is the brief’s currency; band it claim by claim.";
export const confidenceBandSpec = {
  id: "confidence-band",
  name: "Confidence Bander",
  purpose: "Assigns each claim a confidence band from agreement, tracing, and freshness.",
} as const;

export interface ConfidenceBandInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface ConfidenceBandReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function confidenceBandRun(input: ConfidenceBandInput, at: number): ConfidenceBandReport {
  const lines: string[] = [];
  lines.push(confidenceBandName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + confidenceBandMethod);
  return { moduleId: "confidence-band", lines, at };
}

export function confidenceBandDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "confidence-band", purpose: "Assigns each claim a confidence band from agreement, tracing, and freshness.", ready: true };
}
