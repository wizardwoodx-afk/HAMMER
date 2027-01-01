/** Display name. */
export const digestDonorName: string = "Digest Donor";
/** What this integrate module does. */
export const digestDonorPurpose: string = "Donates the week’s research highlights to the weekly digest.";
/** How it works, in prose. */
export const digestDonorMethod: string = "Donations: three lines maximum, each citing its brief.";
/** How it typically mis-fires, in prose. */
export const digestDonorFailureMode: string = "Donations compete with other systems; the donor caps its share.";
/** Operator note. */
export const digestDonorNote: string = "The digest is the weekly letter; research earns its paragraph by being brief.";
export const digestDonorSpec = {
  id: "digest-donor",
  name: "Digest Donor",
  purpose: "Donates the week’s research highlights to the weekly digest.",
} as const;

export interface DigestDonorInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface DigestDonorReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function digestDonorRun(input: DigestDonorInput, at: number): DigestDonorReport {
  const lines: string[] = [];
  lines.push(digestDonorName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + digestDonorMethod);
  return { moduleId: "digest-donor", lines, at };
}

export function digestDonorDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "digest-donor", purpose: "Donates the week’s research highlights to the weekly digest.", ready: true };
}
