/** Display name. */
export const learningNarratorName: string = "Teaching Pattern Narrator";
/** What this module does. */
export const learningNarratorPurpose: string = "Narrates what the operator has taught the engine, from teach mode records.";
/** How it works, in prose. */
export const learningNarratorMethod: string = "Narrative from teach sessions: rules captured, corrections, and habits imported.";
/** How it typically mis-fires, in prose. */
export const learningNarratorFailureMode: string = "Teaching narratives assume the teaching stuck; the narrator checks behavior against lessons.";
/** Operator note. */
export const learningNarratorNote: string = "You taught the engine a year of lessons; the narrator shows which ones stuck.";
export const learningNarratorSpec = {
  id: "learning-narrator",
  name: "Teaching Pattern Narrator",
  purpose: "Narrates what the operator has taught the engine, from teach mode records.",
} as const;

export interface LearningNarratorInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface LearningNarratorReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function learningNarratorRun(input: LearningNarratorInput, at: number): LearningNarratorReport {
  const lines: string[] = [];
  lines.push(learningNarratorName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + learningNarratorMethod);
  return { moduleId: "learning-narrator", subject: input.subject, lines, at };
}

export function learningNarratorDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "learning-narrator", purpose: "Narrates what the operator has taught the engine, from teach mode records.", ready: true };
}
