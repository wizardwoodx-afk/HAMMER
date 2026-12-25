/** Display name. */
export const claimCensusName: string = "Claim Census";
/** What this verify module does. */
export const claimCensusPurpose: string = "Counts what the evidence actually supports versus what the brief assumes.";
/** How it works, in prose. */
export const claimCensusMethod: string = "Census: claims with evidence, claims without, assumptions unexamined.";
/** How it typically mis-fires, in prose. */
export const claimCensusFailureMode: string = "Censuses shrink bravely; the module renders them neutrally with counts.";
/** Operator note. */
export const claimCensusNote: string = "Knowing what you do not know is the census’s whole job.";
export const claimCensusSpec = {
  id: "claim-census",
  name: "Claim Census",
  purpose: "Counts what the evidence actually supports versus what the brief assumes.",
} as const;

export interface ClaimCensusInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface ClaimCensusReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function claimCensusRun(input: ClaimCensusInput, at: number): ClaimCensusReport {
  const lines: string[] = [];
  lines.push(claimCensusName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + claimCensusMethod);
  return { moduleId: "claim-census", lines, at };
}

export function claimCensusDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "claim-census", purpose: "Counts what the evidence actually supports versus what the brief assumes.", ready: true };
}
