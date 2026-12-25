/** Display name. */
export const outlineBuilderName: string = "Outline Builder";
/** What this synthesize module does. */
export const outlineBuilderPurpose: string = "Builds the brief’s outline from the verified claim structure.";
/** How it works, in prose. */
export const outlineBuilderMethod: string = "Outline sections follow the facets; claims sort into sections by facet.";
/** How it typically mis-fires, in prose. */
export const outlineBuilderFailureMode: string = "Outlines fossilize; the builder rebuilds per round from current claims.";
/** Operator note. */
export const outlineBuilderNote: string = "The outline is the brief’s skeleton; build it from evidence, not habit.";
export const outlineBuilderSpec = {
  id: "outline-builder",
  name: "Outline Builder",
  purpose: "Builds the brief’s outline from the verified claim structure.",
} as const;

export interface OutlineBuilderInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface OutlineBuilderReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function outlineBuilderRun(input: OutlineBuilderInput, at: number): OutlineBuilderReport {
  const lines: string[] = [];
  lines.push(outlineBuilderName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + outlineBuilderMethod);
  return { moduleId: "outline-builder", lines, at };
}

export function outlineBuilderDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "outline-builder", purpose: "Builds the brief’s outline from the verified claim structure.", ready: true };
}
