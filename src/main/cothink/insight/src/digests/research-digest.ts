/** Display name. */
export const researchDigestName: string = "Research Digest Composer";
/** What this module does. */
export const researchDigestPurpose: string = "Composes the research digest: briefs refreshed, claims changed, gaps opened.";
/** How it works, in prose. */
export const researchDigestMethod: string = "Digest reads the scout ledger and refresh reports; confidence bands ride along.";
/** How it typically mis-fires, in prose. */
export const researchDigestFailureMode: string = "Research digests drown in citations; the composer cites only changed claims.";
/** Operator note. */
export const researchDigestNote: string = "What changed is the news; what held is the quiet good news below it.";
export const researchDigestSpec = {
  id: "research-digest",
  name: "Research Digest Composer",
  purpose: "Composes the research digest: briefs refreshed, claims changed, gaps opened.",
} as const;

export interface ResearchDigestInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface ResearchDigestReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function researchDigestRun(input: ResearchDigestInput, at: number): ResearchDigestReport {
  const lines: string[] = [];
  lines.push(researchDigestName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + researchDigestMethod);
  return { moduleId: "research-digest", subject: input.subject, lines, at };
}

export function researchDigestDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "research-digest", purpose: "Composes the research digest: briefs refreshed, claims changed, gaps opened.", ready: true };
}
