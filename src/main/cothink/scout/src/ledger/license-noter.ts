/** Display name. */
export const licenseNoterName: string = "License Noter";
/** What this ledger module does. */
export const licenseNoterPurpose: string = "Notes usage rights per source so briefs respect them.";
/** How it works, in prose. */
export const licenseNoterMethod: string = "License classes: open, attributed, restricted; restricted sources mark their claims.";
/** How it typically mis-fires, in prose. */
export const licenseNoterFailureMode: string = "License notes feel legalistic; they are what keeps briefs shareable.";
/** Operator note. */
export const licenseNoterNote: string = "Rights belong to the source’s identity; note them or lose the brief’s portability.";
export const licenseNoterSpec = {
  id: "license-noter",
  name: "License Noter",
  purpose: "Notes usage rights per source so briefs respect them.",
} as const;

export interface LicenseNoterInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface LicenseNoterReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function licenseNoterRun(input: LicenseNoterInput, at: number): LicenseNoterReport {
  const lines: string[] = [];
  lines.push(licenseNoterName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + licenseNoterMethod);
  return { moduleId: "license-noter", lines, at };
}

export function licenseNoterDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "license-noter", purpose: "Notes usage rights per source so briefs respect them.", ready: true };
}
