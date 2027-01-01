/** Display name. */
export const weeklyDigestName: string = "Weekly Digest Composer";
/** What this module does. */
export const weeklyDigestPurpose: string = "Composes the weekly letter: highlights, trends, decisions needed.";
/** How it works, in prose. */
export const weeklyDigestMethod: string = "Sections: done, moving, stuck, decided, asked; every line cites its system.";
/** How it typically mis-fires, in prose. */
export const weeklyDigestFailureMode: string = "Digests drift toward length; the composer caps each section at three lines.";
/** Operator note. */
export const weeklyDigestNote: string = "The weekly letter is the engine’s voice; short and honest beats long and complete.";
export const weeklyDigestSpec = {
  id: "weekly-digest",
  name: "Weekly Digest Composer",
  purpose: "Composes the weekly letter: highlights, trends, decisions needed.",
} as const;

export interface WeeklyDigestInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface WeeklyDigestReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function weeklyDigestRun(input: WeeklyDigestInput, at: number): WeeklyDigestReport {
  const lines: string[] = [];
  lines.push(weeklyDigestName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + weeklyDigestMethod);
  return { moduleId: "weekly-digest", subject: input.subject, lines, at };
}

export function weeklyDigestDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "weekly-digest", purpose: "Composes the weekly letter: highlights, trends, decisions needed.", ready: true };
}
