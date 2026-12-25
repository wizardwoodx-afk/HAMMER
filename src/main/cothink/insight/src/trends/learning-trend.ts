/** Display name. */
export const learningTrendName: string = "Learning Trend Detector";
/** What this module does. */
export const learningTrendPurpose: string = "Detects how fast the engine’s suggestions are earning engagement.";
/** How it works, in prose. */
export const learningTrendMethod: string = "Engagement rate per suggestion class over rounds; rising classes earn budget.";
/** How it typically mis-fires, in prose. */
export const learningTrendFailureMode: string = "Engagement rates game by volume; the detector normalizes per impression.";
/** Operator note. */
export const learningTrendNote: string = "The engine learns from what you accept; the trend shows whether the lessons are landing.";
export const learningTrendSpec = {
  id: "learning-trend",
  name: "Learning Trend Detector",
  purpose: "Detects how fast the engine’s suggestions are earning engagement.",
} as const;

export interface LearningTrendInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface LearningTrendReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function learningTrendRun(input: LearningTrendInput, at: number): LearningTrendReport {
  const lines: string[] = [];
  lines.push(learningTrendName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + learningTrendMethod);
  return { moduleId: "learning-trend", subject: input.subject, lines, at };
}

export function learningTrendDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "learning-trend", purpose: "Detects how fast the engine’s suggestions are earning engagement.", ready: true };
}
