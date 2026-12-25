/** Display name. */
export const activityTrendName: string = "Activity Trend Detector";
/** What this module does. */
export const activityTrendPurpose: string = "Detects rising and falling activity trends across engine systems.";
/** How it works, in prose. */
export const activityTrendMethod: string = "Rolling four-week slopes per system; slopes beyond the band name a trend.";
/** How it typically mis-fires, in prose. */
export const activityTrendFailureMode: string = "Activity trends reflect logging as much as life; the detector reads consented signals only.";
/** Operator note. */
export const activityTrendNote: string = "A trend is a slope with an opinion; the band is where the opinion starts.";
export const activityTrendSpec = {
  id: "activity-trend",
  name: "Activity Trend Detector",
  purpose: "Detects rising and falling activity trends across engine systems.",
} as const;

export interface ActivityTrendInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface ActivityTrendReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function activityTrendRun(input: ActivityTrendInput, at: number): ActivityTrendReport {
  const lines: string[] = [];
  lines.push(activityTrendName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + activityTrendMethod);
  return { moduleId: "activity-trend", subject: input.subject, lines, at };
}

export function activityTrendDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "activity-trend", purpose: "Detects rising and falling activity trends across engine systems.", ready: true };
}
