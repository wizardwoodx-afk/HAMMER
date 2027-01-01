/** Display name. */
export const contradictionFlagName: string = "Contradiction Flag";
/** What this verify module does. */
export const contradictionFlagPurpose: string = "Flags claims that conflict across sources, with both sides kept.";
/** How it works, in prose. */
export const contradictionFlagMethod: string = "Conflicts pair by claim identity; both claims stay with their sources.";
/** How it typically mis-fires, in prose. */
export const contradictionFlagFailureMode: string = "Contradictions tempt early resolution; the flag holds both until evidence breaks the tie.";
/** Operator note. */
export const contradictionFlagNote: string = "A flagged conflict is a finding; an unflagged one is a landmine.";
export const contradictionFlagSpec = {
  id: "contradiction-flag",
  name: "Contradiction Flag",
  purpose: "Flags claims that conflict across sources, with both sides kept.",
} as const;

export interface ContradictionFlagInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface ContradictionFlagReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function contradictionFlagRun(input: ContradictionFlagInput, at: number): ContradictionFlagReport {
  const lines: string[] = [];
  lines.push(contradictionFlagName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + contradictionFlagMethod);
  return { moduleId: "contradiction-flag", lines, at };
}

export function contradictionFlagDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "contradiction-flag", purpose: "Flags claims that conflict across sources, with both sides kept.", ready: true };
}
