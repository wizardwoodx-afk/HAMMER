/** Display name. */
export const securityDigestName: string = "Security Digest Composer";
/** What this module does. */
export const securityDigestPurpose: string = "Composes the periodic security digest: posture, incidents, drills.";
/** How it works, in prose. */
export const securityDigestMethod: string = "Digest reads posture report, incident desk, and drill log; severity sorts first.";
/** How it typically mis-fires, in prose. */
export const securityDigestFailureMode: string = "Security digests numb without incidents; the composer leads with what changed.";
/** Operator note. */
export const securityDigestNote: string = "Security that never speaks is assumed absent; the digest speaks regularly.";
export const securityDigestSpec = {
  id: "security-digest",
  name: "Security Digest Composer",
  purpose: "Composes the periodic security digest: posture, incidents, drills.",
} as const;

export interface SecurityDigestInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface SecurityDigestReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function securityDigestRun(input: SecurityDigestInput, at: number): SecurityDigestReport {
  const lines: string[] = [];
  lines.push(securityDigestName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + securityDigestMethod);
  return { moduleId: "security-digest", subject: input.subject, lines, at };
}

export function securityDigestDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "security-digest", purpose: "Composes the periodic security digest: posture, incidents, drills.", ready: true };
}
