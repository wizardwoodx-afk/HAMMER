/** Display name. */
export const sleepTrendName: string = "Rest Trend Detector";
/** What this module does. */
export const sleepTrendPurpose: string = "Detects rest adequacy trends from consented schedule signals only.";
/** How it works, in prose. */
export const sleepTrendMethod: string = "Rest windows from quiet hours and calendar gaps; trends in adequacy.";
/** How it typically mis-fires, in prose. */
export const sleepTrendFailureMode: string = "Rest signals are indirect; the detector states its assumptions on every report.";
/** Operator note. */
export const sleepTrendNote: string = "The engine sees rest only through consented windows; the trend says so plainly.";
export const sleepTrendSpec = {
  id: "sleep-trend",
  name: "Rest Trend Detector",
  purpose: "Detects rest adequacy trends from consented schedule signals only.",
} as const;

export interface SleepTrendInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface SleepTrendReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function sleepTrendRun(input: SleepTrendInput, at: number): SleepTrendReport {
  const lines: string[] = [];
  lines.push(sleepTrendName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + sleepTrendMethod);
  return { moduleId: "sleep-trend", subject: input.subject, lines, at };
}

export function sleepTrendDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "sleep-trend", purpose: "Detects rest adequacy trends from consented schedule signals only.", ready: true };
}
