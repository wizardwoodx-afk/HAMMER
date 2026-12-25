/** Display name. */
export const appendixBuilderName: string = "Appendix Builder";
/** What this synthesize module does. */
export const appendixBuilderPurpose: string = "Builds the appendix: methodology, limits, and the full source list.";
/** How it works, in prose. */
export const appendixBuilderMethod: string = "Appendix documents how the brief was built and where it is thin.";
/** How it typically mis-fires, in prose. */
export const appendixBuilderFailureMode: string = "Appendices get skipped by readers and needed by auditors; build both for.";
/** Operator note. */
export const appendixBuilderNote: string = "The appendix is the brief’s honesty receipt; write it for the auditor who will come.";
export const appendixBuilderSpec = {
  id: "appendix-builder",
  name: "Appendix Builder",
  purpose: "Builds the appendix: methodology, limits, and the full source list.",
} as const;

export interface AppendixBuilderInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface AppendixBuilderReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function appendixBuilderRun(input: AppendixBuilderInput, at: number): AppendixBuilderReport {
  const lines: string[] = [];
  lines.push(appendixBuilderName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + appendixBuilderMethod);
  return { moduleId: "appendix-builder", lines, at };
}

export function appendixBuilderDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "appendix-builder", purpose: "Builds the appendix: methodology, limits, and the full source list.", ready: true };
}
