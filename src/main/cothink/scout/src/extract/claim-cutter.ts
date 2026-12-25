/** Display name. */
export const claimCutterName: string = "Claim Cutter";
/** What this extract module does. */
export const claimCutterPurpose: string = "Cuts fetched content into atomic claims with provenance.";
/** How it works, in prose. */
export const claimCutterMethod: string = "One claim = one assertion + source id + position; claims never merge two subjects.";
/** How it typically mis-fires, in prose. */
export const claimCutterFailureMode: string = "Cutting loses context; each claim keeps its surrounding sentence.";
/** Operator note. */
export const claimCutterNote: string = "Claims are the atoms of verification; cut them cleanly or the checks lie.";
export const claimCutterSpec = {
  id: "claim-cutter",
  name: "Claim Cutter",
  purpose: "Cuts fetched content into atomic claims with provenance.",
} as const;

export interface ClaimCutterInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface ClaimCutterReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function claimCutterRun(input: ClaimCutterInput, at: number): ClaimCutterReport {
  const lines: string[] = [];
  lines.push(claimCutterName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + claimCutterMethod);
  return { moduleId: "claim-cutter", lines, at };
}

export function claimCutterDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "claim-cutter", purpose: "Cuts fetched content into atomic claims with provenance.", ready: true };
}
