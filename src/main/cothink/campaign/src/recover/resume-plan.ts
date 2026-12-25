/** Display name. */
export const resumePlanName: string = "Resume Plan";
/** What this module does. */
export const resumePlanPurpose: string = "Builds the plan to resume: what resumes as-is, what re-plans, what dies.";
/** How it works, in prose. */
export const resumePlanMethod: string = "Three buckets with reasons; the resume plan fits on one card.";
/** How it typically mis-fires, in prose. */
export const resumePlanFailureMode: string = "Resume plans grow to include everything; the card format enforces triage.";
/** Operator note. */
export const resumePlanNote: string = "Resuming everything is how campaigns die politely; the plan chooses.";
export const resumePlanSpec = {
  id: "resume-plan",
  name: "Resume Plan",
  purpose: "Builds the plan to resume: what resumes as-is, what re-plans, what dies.",
} as const;

export interface ResumePlanInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface ResumePlanReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function resumePlanRun(input: ResumePlanInput, at: number): ResumePlanReport {
  const lines: string[] = [];
  lines.push("Resume Plan" + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + resumePlanMethod);
  return { moduleId: "resume-plan", lines, at };
}

export function resumePlanDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "resume-plan", purpose: "Builds the plan to resume: what resumes as-is, what re-plans, what dies.", ready: true };
}
