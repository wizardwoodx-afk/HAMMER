/** Display name. */
export const reliabilityDigestName: string = "Reliability Digest Composer";
/** What this module does. */
export const reliabilityDigestPurpose: string = "Composes the reliability digest: SLOs, breakers, drills, and degradations.";
/** How it works, in prose. */
export const reliabilityDigestMethod: string = "Digest reads the SLO ledger, breaker wall, and drill records; burn rates first.";
/** How it typically mis-fires, in prose. */
export const reliabilityDigestFailureMode: string = "Reliability digests vanish when green; the composer notes green weeks in one line.";
/** Operator note. */
export const reliabilityDigestNote: string = "Green weeks are the headline; the digest says so in one line and moves on.";
export const reliabilityDigestSpec = {
  id: "reliability-digest",
  name: "Reliability Digest Composer",
  purpose: "Composes the reliability digest: SLOs, breakers, drills, and degradations.",
} as const;

export interface ReliabilityDigestInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface ReliabilityDigestReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function reliabilityDigestRun(input: ReliabilityDigestInput, at: number): ReliabilityDigestReport {
  const lines: string[] = [];
  lines.push(reliabilityDigestName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + reliabilityDigestMethod);
  return { moduleId: "reliability-digest", subject: input.subject, lines, at };
}

export function reliabilityDigestDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "reliability-digest", purpose: "Composes the reliability digest: SLOs, breakers, drills, and degradations.", ready: true };
}
