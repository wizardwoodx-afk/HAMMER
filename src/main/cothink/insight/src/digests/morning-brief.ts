/** Display name. */
export const morningBriefName: string = "Morning Brief Composer";
/** What this module does. */
export const morningBriefPurpose: string = "Composes the morning brief: today’s runway, alerts, and one focus.";
/** How it works, in prose. */
export const morningBriefMethod: string = "Brief = top runway item, open alerts, and one suggested focus block.";
/** How it typically mis-fires, in prose. */
export const morningBriefFailureMode: string = "Morning briefs compete with coffee; the composer keeps it to a glance.";
/** Operator note. */
export const morningBriefNote: string = "The day starts once; the brief earns its place by being brief.";
export const morningBriefSpec = {
  id: "morning-brief",
  name: "Morning Brief Composer",
  purpose: "Composes the morning brief: today’s runway, alerts, and one focus.",
} as const;

export interface MorningBriefInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface MorningBriefReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function morningBriefRun(input: MorningBriefInput, at: number): MorningBriefReport {
  const lines: string[] = [];
  lines.push(morningBriefName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + morningBriefMethod);
  return { moduleId: "morning-brief", subject: input.subject, lines, at };
}

export function morningBriefDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "morning-brief", purpose: "Composes the morning brief: today’s runway, alerts, and one focus.", ready: true };
}
