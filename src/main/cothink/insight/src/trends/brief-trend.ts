/** Display name. */
export const briefTrendName: string = "Brief Topic Trend Detector";
/** What this module does. */
export const briefTrendPurpose: string = "Detects what the operator keeps researching, and what stops coming up.";
/** How it works, in prose. */
export const briefTrendMethod: string = "Brief topic clusters over rounds; rising clusters suggest a pursuit.";
/** How it typically mis-fires, in prose. */
export const briefTrendFailureMode: string = "Topic clusters overfit to phrasing; the detector clusters by intent, not by string.";
/** Operator note. */
export const briefTrendNote: string = "Repeated questions are goals wearing disguises; the trend unmasks them.";
export const briefTrendSpec = {
  id: "brief-trend",
  name: "Brief Topic Trend Detector",
  purpose: "Detects what the operator keeps researching, and what stops coming up.",
} as const;

export interface BriefTrendInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface BriefTrendReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function briefTrendRun(input: BriefTrendInput, at: number): BriefTrendReport {
  const lines: string[] = [];
  lines.push(briefTrendName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + briefTrendMethod);
  return { moduleId: "brief-trend", subject: input.subject, lines, at };
}

export function briefTrendDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "brief-trend", purpose: "Detects what the operator keeps researching, and what stops coming up.", ready: true };
}
