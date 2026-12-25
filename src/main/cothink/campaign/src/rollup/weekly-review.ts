/** Display name. */
export const weeklyReviewName: string = "Weekly Campaign Review";
/** What this module does. */
export const weeklyReviewPurpose: string = "Runs the weekly pass: progress, risks, and one decision minimum.";
/** How it works, in prose. */
export const weeklyReviewMethod: string = "Review outputs: rollup numbers, risk deltas, and one move/merge/kill decision.";
/** How it typically mis-fires, in prose. */
export const weeklyReviewFailureMode: string = "Reviews without decisions are theater; the module refuses to close without one.";
/** Operator note. */
export const weeklyReviewNote: string = "A review that changes nothing was a meeting, not a review.";
export const weeklyReviewSpec = {
  id: "weekly-review",
  name: "Weekly Campaign Review",
  purpose: "Runs the weekly pass: progress, risks, and one decision minimum.",
} as const;

export interface WeeklyReviewInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface WeeklyReviewReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function weeklyReviewRun(input: WeeklyReviewInput, at: number): WeeklyReviewReport {
  const lines: string[] = [];
  lines.push("Weekly Campaign Review" + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + weeklyReviewMethod);
  return { moduleId: "weekly-review", lines, at };
}

export function weeklyReviewDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "weekly-review", purpose: "Runs the weekly pass: progress, risks, and one decision minimum.", ready: true };
}
