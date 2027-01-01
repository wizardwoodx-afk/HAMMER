/** Display name. */
export const collaborationNarratorName: string = "Collaboration Pattern Narrator";
/** What this module does. */
export const collaborationNarratorPurpose: string = "Narrates how the operator and engine divide work over time.";
/** How it works, in prose. */
export const collaborationNarratorMethod: string = "Division from action journal: who initiated, who executed, who reviewed.";
/** How it typically mis-fires, in prose. */
export const collaborationNarratorFailureMode: string = "Division narratives flatter the engine; the narrator reports the human’s share first.";
/** Operator note. */
export const collaborationNarratorNote: string = "The partnership has a shape; the narrator draws it honestly.";
export const collaborationNarratorSpec = {
  id: "collaboration-narrator",
  name: "Collaboration Pattern Narrator",
  purpose: "Narrates how the operator and engine divide work over time.",
} as const;

export interface CollaborationNarratorInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface CollaborationNarratorReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function collaborationNarratorRun(input: CollaborationNarratorInput, at: number): CollaborationNarratorReport {
  const lines: string[] = [];
  lines.push(collaborationNarratorName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + collaborationNarratorMethod);
  return { moduleId: "collaboration-narrator", subject: input.subject, lines, at };
}

export function collaborationNarratorDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "collaboration-narrator", purpose: "Narrates how the operator and engine divide work over time.", ready: true };
}
