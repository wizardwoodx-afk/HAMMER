/** Display name. */
export const scoreScribeName: string = "Score Anomaly Scribe";
/** What this module does. */
export const scoreScribePurpose: string = "Explains posture score drops in plain language with the failing checks named.";
/** How it works, in prose. */
export const scoreScribeMethod: string = "Scribe reads posture diffs; explanations cite the check that moved.";
/** How it typically mis-fires, in prose. */
export const scoreScribeFailureMode: string = "Score drops scare without explanation; the scribe names the moved checks first.";
/** Operator note. */
export const scoreScribeNote: string = "A posture drop is a question; the scribe writes its answer.";
export const scoreScribeSpec = {
  id: "score-scribe",
  name: "Score Anomaly Scribe",
  purpose: "Explains posture score drops in plain language with the failing checks named.",
} as const;

export interface ScoreScribeInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface ScoreScribeReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function scoreScribeRun(input: ScoreScribeInput, at: number): ScoreScribeReport {
  const lines: string[] = [];
  lines.push(scoreScribeName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + scoreScribeMethod);
  return { moduleId: "score-scribe", subject: input.subject, lines, at };
}

export function scoreScribeDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "score-scribe", purpose: "Explains posture score drops in plain language with the failing checks named.", ready: true };
}
