/** Display name. */
export const openQuestionsName: string = "Open Questions Composer";
/** What this synthesize module does. */
export const openQuestionsPurpose: string = "Composes the open-questions section from the claim census.";
/** How it works, in prose. */
export const openQuestionsMethod: string = "Open questions cite what is missing and the query that would close them.";
/** How it typically mis-fires, in prose. */
export const openQuestionsFailureMode: string = "Open sections feel weak; they are the brief’s honesty dividend.";
/** Operator note. */
export const openQuestionsNote: string = "A brief that lists what it does not know is trusted more, not less.";
export const openQuestionsSpec = {
  id: "open-questions",
  name: "Open Questions Composer",
  purpose: "Composes the open-questions section from the claim census.",
} as const;

export interface OpenQuestionsInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface OpenQuestionsReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function openQuestionsRun(input: OpenQuestionsInput, at: number): OpenQuestionsReport {
  const lines: string[] = [];
  lines.push(openQuestionsName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + openQuestionsMethod);
  return { moduleId: "open-questions", lines, at };
}

export function openQuestionsDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "open-questions", purpose: "Composes the open-questions section from the claim census.", ready: true };
}
