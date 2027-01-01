/** Display name. */
export const contradictionBriefName: string = "Contradiction Brief";
/** What this synthesize module does. */
export const contradictionBriefPurpose: string = "Composes the conflicts section with both sides and the deciding evidence needed.";
/** How it works, in prose. */
export const contradictionBriefMethod: string = "Each conflict: side A with citations, side B with citations, and what would settle it.";
/** How it typically mis-fires, in prose. */
export const contradictionBriefFailureMode: string = "Conflict sections tempt winners; the composer keeps both sides equal until evidence acts.";
/** Operator note. */
export const contradictionBriefNote: string = "Conflicts are the brief’s live wires; present them, do not bury them.";
export const contradictionBriefSpec = {
  id: "contradiction-brief",
  name: "Contradiction Brief",
  purpose: "Composes the conflicts section with both sides and the deciding evidence needed.",
} as const;

export interface ContradictionBriefInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface ContradictionBriefReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function contradictionBriefRun(input: ContradictionBriefInput, at: number): ContradictionBriefReport {
  const lines: string[] = [];
  lines.push(contradictionBriefName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + contradictionBriefMethod);
  return { moduleId: "contradiction-brief", lines, at };
}

export function contradictionBriefDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "contradiction-brief", purpose: "Composes the conflicts section with both sides and the deciding evidence needed.", ready: true };
}
