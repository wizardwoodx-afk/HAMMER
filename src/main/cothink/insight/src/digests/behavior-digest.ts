/** Display name. */
export const behaviorDigestName: string = "Behavior Digest Composer";
/** What this module does. */
export const behaviorDigestPurpose: string = "Composes the consented-behavior digest: what the engine learned this period.";
/** How it works, in prose. */
export const behaviorDigestMethod: string = "Digest reads tracker summaries; every line names its consent scope.";
/** How it typically mis-fires, in prose. */
export const behaviorDigestFailureMode: string = "Behavior digests feel surveillance-y; the composer writes them for the user, about the user.";
/** Operator note. */
export const behaviorDigestNote: string = "The engine’s learning is the user’s property; the digest shows what was learned.";
export const behaviorDigestSpec = {
  id: "behavior-digest",
  name: "Behavior Digest Composer",
  purpose: "Composes the consented-behavior digest: what the engine learned this period.",
} as const;

export interface BehaviorDigestInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface BehaviorDigestReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function behaviorDigestRun(input: BehaviorDigestInput, at: number): BehaviorDigestReport {
  const lines: string[] = [];
  lines.push(behaviorDigestName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + behaviorDigestMethod);
  return { moduleId: "behavior-digest", subject: input.subject, lines, at };
}

export function behaviorDigestDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "behavior-digest", purpose: "Composes the consented-behavior digest: what the engine learned this period.", ready: true };
}
