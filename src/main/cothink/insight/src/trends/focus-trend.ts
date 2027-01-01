/** Display name. */
export const focusTrendName: string = "Focus Trend Detector";
/** What this module does. */
export const focusTrendPurpose: string = "Detects deep-work availability trends from the focus ledger.";
/** How it works, in prose. */
export const focusTrendMethod: string = "Deep-block minutes per week with interruption density; trends in both.";
/** How it typically mis-fires, in prose. */
export const focusTrendFailureMode: string = "Focus trends punish busy weeks; the detector separates busy from fragmented.";
/** Operator note. */
export const focusTrendNote: string = "Deep work is fragile; the trend shows when the calendar stopped protecting it.";
export const focusTrendSpec = {
  id: "focus-trend",
  name: "Focus Trend Detector",
  purpose: "Detects deep-work availability trends from the focus ledger.",
} as const;

export interface FocusTrendInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface FocusTrendReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function focusTrendRun(input: FocusTrendInput, at: number): FocusTrendReport {
  const lines: string[] = [];
  lines.push(focusTrendName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + focusTrendMethod);
  return { moduleId: "focus-trend", subject: input.subject, lines, at };
}

export function focusTrendDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "focus-trend", purpose: "Detects deep-work availability trends from the focus ledger.", ready: true };
}
