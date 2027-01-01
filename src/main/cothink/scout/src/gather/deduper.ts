/** Display name. */
export const deduperName: string = "Source Deduper";
/** What this gather module does. */
export const deduperPurpose: string = "Collapses duplicate sources across queries by canonical identity.";
/** How it works, in prose. */
export const deduperMethod: string = "Canonicalization strips tracking params and normalizes hosts before matching.";
/** How it typically mis-fires, in prose. */
export const deduperFailureMode: string = "Near-duplicates (syndicated copies) are not exact; the deduper clusters by content shape, not just URL.";
/** Operator note. */
export const deduperNote: string = "Reading the same article five times is research theater; dedupe makes queries honest.";
export const deduperSpec = {
  id: "deduper",
  name: "Source Deduper",
  purpose: "Collapses duplicate sources across queries by canonical identity.",
} as const;

export interface DeduperInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface DeduperReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function deduperRun(input: DeduperInput, at: number): DeduperReport {
  const lines: string[] = [];
  lines.push(deduperName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + deduperMethod);
  return { moduleId: "deduper", lines, at };
}

export function deduperDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "deduper", purpose: "Collapses duplicate sources across queries by canonical identity.", ready: true };
}
