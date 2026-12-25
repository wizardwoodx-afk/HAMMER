/** Display name. */
export const outageScribeName: string = "Outage Narrative Scribe";
/** What this module does. */
export const outageScribePurpose: string = "Writes the human summary of a reliability incident from its timeline.";
/** How it works, in prose. */
export const outageScribeMethod: string = "Narrative from the outage record: start, detection, mitigation, end, and impact.";
/** How it typically mis-fires, in prose. */
export const outageScribeFailureMode: string = "Outage narratives drift to blame; the scribe writes systems and timings only.";
/** Operator note. */
export const outageScribeNote: string = "Every outage is a story; the scribe writes the boring, true version.";
export const outageScribeSpec = {
  id: "outage-scribe",
  name: "Outage Narrative Scribe",
  purpose: "Writes the human summary of a reliability incident from its timeline.",
} as const;

export interface OutageScribeInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface OutageScribeReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function outageScribeRun(input: OutageScribeInput, at: number): OutageScribeReport {
  const lines: string[] = [];
  lines.push(outageScribeName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + outageScribeMethod);
  return { moduleId: "outage-scribe", subject: input.subject, lines, at };
}

export function outageScribeDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "outage-scribe", purpose: "Writes the human summary of a reliability incident from its timeline.", ready: true };
}
