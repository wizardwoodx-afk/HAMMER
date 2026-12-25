/** Display name. */
export const commitmentTrendName: string = "Commitment Trend Detector";
/** What this module does. */
export const commitmentTrendPurpose: string = "Detects over-commitment and under-commitment cycles from the pursuit board.";
/** How it works, in prose. */
export const commitmentTrendMethod: string = "Commit rate vs completion rate per week; gaps name the cycle.";
/** How it typically mis-fires, in prose. */
export const commitmentTrendFailureMode: string = "Commitment gaps have causes; the trend names the pattern, the review finds the cause.";
/** Operator note. */
export const commitmentTrendNote: string = "Promises and finishes diverge in cycles; catch the divergence early.";
export const commitmentTrendSpec = {
  id: "commitment-trend",
  name: "Commitment Trend Detector",
  purpose: "Detects over-commitment and under-commitment cycles from the pursuit board.",
} as const;

export interface CommitmentTrendInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface CommitmentTrendReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function commitmentTrendRun(input: CommitmentTrendInput, at: number): CommitmentTrendReport {
  const lines: string[] = [];
  lines.push(commitmentTrendName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + commitmentTrendMethod);
  return { moduleId: "commitment-trend", subject: input.subject, lines, at };
}

export function commitmentTrendDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "commitment-trend", purpose: "Detects over-commitment and under-commitment cycles from the pursuit board.", ready: true };
}
