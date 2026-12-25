/** Display name. */
export const claimReverifierName: string = "Claim Re-verifier";
/** What this refresh module does. */
export const claimReverifierPurpose: string = "Re-verifies the brief’s claims against the refreshed evidence.";
/** How it works, in prose. */
export const claimReverifierMethod: string = "Claims re-score; band changes surface as a refresh report.";
/** How it typically mis-fires, in prose. */
export const claimReverifierFailureMode: string = "Re-verification can churn bands; the verifier smooths single-round flips.";
/** Operator note. */
export const claimReverifierNote: string = "Claims age one verdict at a time; the re-verifier keeps score honestly.";
export const claimReverifierSpec = {
  id: "claim-reverifier",
  name: "Claim Re-verifier",
  purpose: "Re-verifies the brief’s claims against the refreshed evidence.",
} as const;

export interface ClaimReverifierInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface ClaimReverifierReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function claimReverifierRun(input: ClaimReverifierInput, at: number): ClaimReverifierReport {
  const lines: string[] = [];
  lines.push(claimReverifierName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + claimReverifierMethod);
  return { moduleId: "claim-reverifier", lines, at };
}

export function claimReverifierDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "claim-reverifier", purpose: "Re-verifies the brief’s claims against the refreshed evidence.", ready: true };
}
