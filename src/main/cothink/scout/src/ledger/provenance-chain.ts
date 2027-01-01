/** Display name. */
export const provenanceChainName: string = "Provenance Chain Builder";
/** What this ledger module does. */
export const provenanceChainPurpose: string = "Keeps the full provenance chain per claim: source, span, extractor, round.";
/** How it works, in prose. */
export const provenanceChainMethod: string = "Chains are append-only; each round extends, never edits.";
/** How it typically mis-fires, in prose. */
export const provenanceChainFailureMode: string = "Chains grow heavy; the builder compacts old rounds with digests.";
/** Operator note. */
export const provenanceChainNote: string = "Provenance is the brief’s spine; keep it whole and append-only.";
export const provenanceChainSpec = {
  id: "provenance-chain",
  name: "Provenance Chain Builder",
  purpose: "Keeps the full provenance chain per claim: source, span, extractor, round.",
} as const;

export interface ProvenanceChainInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface ProvenanceChainReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function provenanceChainRun(input: ProvenanceChainInput, at: number): ProvenanceChainReport {
  const lines: string[] = [];
  lines.push(provenanceChainName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + provenanceChainMethod);
  return { moduleId: "provenance-chain", lines, at };
}

export function provenanceChainDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "provenance-chain", purpose: "Keeps the full provenance chain per claim: source, span, extractor, round.", ready: true };
}
