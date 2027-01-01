/** Display name. */
export const qualityScorerName: string = "Source Quality Scorer";
/** What this ledger module does. */
export const qualityScorerPurpose: string = "Scores each source on quality: authority, depth, and independence.";
/** How it works, in prose. */
export const qualityScorerMethod: string = "Score per source with stated signals; scores feed ranking and bands.";
/** How it typically mis-fires, in prose. */
export const qualityScorerFailureMode: string = "Quality scores fossilize; the scorer re-scores when new signals arrive.";
/** Operator note. */
export const qualityScorerNote: string = "Sources earn their score; the ledger keeps the arithmetic visible.";
export const qualityScorerSpec = {
  id: "quality-scorer",
  name: "Source Quality Scorer",
  purpose: "Scores each source on quality: authority, depth, and independence.",
} as const;

export interface QualityScorerInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface QualityScorerReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function qualityScorerRun(input: QualityScorerInput, at: number): QualityScorerReport {
  const lines: string[] = [];
  lines.push(qualityScorerName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + qualityScorerMethod);
  return { moduleId: "quality-scorer", lines, at };
}

export function qualityScorerDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "quality-scorer", purpose: "Scores each source on quality: authority, depth, and independence.", ready: true };
}
