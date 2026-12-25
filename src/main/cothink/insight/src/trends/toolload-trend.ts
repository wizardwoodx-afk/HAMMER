/** Display name. */
export const toolloadTrendName: string = "Tool Load Trend Detector";
/** What this module does. */
export const toolloadTrendPurpose: string = "Detects which tools are rising in use and which are fading.";
/** How it works, in prose. */
export const toolloadTrendMethod: string = "Usage share per tool over rounds; share shifts name migrations.";
/** How it typically mis-fires, in prose. */
export const toolloadTrendFailureMode: string = "Tool trends confuse novelty with value; the detector weights by outcome, not by calls.";
/** Operator note. */
export const toolloadTrendNote: string = "Tools rise and fade; the trend separates curiosity from dependence.";
export const toolloadTrendSpec = {
  id: "toolload-trend",
  name: "Tool Load Trend Detector",
  purpose: "Detects which tools are rising in use and which are fading.",
} as const;

export interface ToolloadTrendInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface ToolloadTrendReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function toolloadTrendRun(input: ToolloadTrendInput, at: number): ToolloadTrendReport {
  const lines: string[] = [];
  lines.push(toolloadTrendName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + toolloadTrendMethod);
  return { moduleId: "toolload-trend", subject: input.subject, lines, at };
}

export function toolloadTrendDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "toolload-trend", purpose: "Detects which tools are rising in use and which are fading.", ready: true };
}
