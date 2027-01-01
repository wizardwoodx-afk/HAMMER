/** Display name. */
export const citationsInlineName: string = "Inline Citation Writer";
/** What this synthesize module does. */
export const citationsInlinePurpose: string = "Writes inline citations that map to the source ledger by id.";
/** How it works, in prose. */
export const citationsInlineMethod: string = "Citation ids stable across rounds; renumbering is forbidden mid-brief.";
/** How it typically mis-fires, in prose. */
export const citationsInlineFailureMode: string = "Citation ids churn across edits; stability is what makes later verification possible.";
/** Operator note. */
export const citationsInlineNote: string = "A citation is a promise that the reader can check; ids keep the promise cheap.";
export const citationsInlineSpec = {
  id: "citations-inline",
  name: "Inline Citation Writer",
  purpose: "Writes inline citations that map to the source ledger by id.",
} as const;

export interface CitationsInlineInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface CitationsInlineReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function citationsInlineRun(input: CitationsInlineInput, at: number): CitationsInlineReport {
  const lines: string[] = [];
  lines.push(citationsInlineName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + citationsInlineMethod);
  return { moduleId: "citations-inline", lines, at };
}

export function citationsInlineDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "citations-inline", purpose: "Writes inline citations that map to the source ledger by id.", ready: true };
}
