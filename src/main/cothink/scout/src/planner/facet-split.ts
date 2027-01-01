/** Display name. */
export const facetSplitName: string = "Facet Split Planner";
/** What this planner module does. */
export const facetSplitPurpose: string = "Splits a research brief into its natural facets: what, who, when, how much.";
/** How it works, in prose. */
export const facetSplitMethod: string = "One query per facet, ordered from most to least load-bearing.";
/** How it typically mis-fires, in prose. */
export const facetSplitFailureMode: string = "Facets overlap and double-count sources; the planner marks overlap as expected, not as failure.";
/** Operator note. */
export const facetSplitNote: string = "A question well-split is half answered; the split is the plan.";
export const facetSplitSpec = {
  id: "facet-split",
  name: "Facet Split Planner",
  purpose: "Splits a research brief into its natural facets: what, who, when, how much.",
} as const;

export interface FacetSplitInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface FacetSplitReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function facetSplitRun(input: FacetSplitInput, at: number): FacetSplitReport {
  const lines: string[] = [];
  lines.push(facetSplitName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + facetSplitMethod);
  return { moduleId: "facet-split", lines, at };
}

export function facetSplitDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "facet-split", purpose: "Splits a research brief into its natural facets: what, who, when, how much.", ready: true };
}
