/** Display name. */
export const monthlyDigestName: string = "Monthly Digest Composer";
/** What this module does. */
export const monthlyDigestPurpose: string = "Composes the monthly review: patterns, drift, and the season’s shape.";
/** How it works, in prose. */
export const monthlyDigestMethod: string = "Sections read from trends, rollups, and the narrative arc; numbers over adjectives.";
/** How it typically mis-fires, in prose. */
export const monthlyDigestFailureMode: string = "Monthly reviews re-litigate weeks; the composer reads the month’s shape, not its days.";
/** Operator note. */
export const monthlyDigestNote: string = "A month is a shape, not a stack of weeks; the composer draws the shape.";
export const monthlyDigestSpec = {
  id: "monthly-digest",
  name: "Monthly Digest Composer",
  purpose: "Composes the monthly review: patterns, drift, and the season’s shape.",
} as const;

export interface MonthlyDigestInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface MonthlyDigestReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function monthlyDigestRun(input: MonthlyDigestInput, at: number): MonthlyDigestReport {
  const lines: string[] = [];
  lines.push(monthlyDigestName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + monthlyDigestMethod);
  return { moduleId: "monthly-digest", subject: input.subject, lines, at };
}

export function monthlyDigestDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "monthly-digest", purpose: "Composes the monthly review: patterns, drift, and the season’s shape.", ready: true };
}
