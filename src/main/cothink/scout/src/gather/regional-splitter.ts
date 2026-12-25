/** Display name. */
export const regionalSplitterName: string = "Regional Splitter";
/** What this gather module does. */
export const regionalSplitterPurpose: string = "Splits gathering by region when answers differ by jurisdiction or market.";
/** How it works, in prose. */
export const regionalSplitterMethod: string = "Region-scoped queries per active region; results carry region tags.";
/** How it typically mis-fires, in prose. */
export const regionalSplitterFailureMode: string = "Regional splits double cost; the splitter activates only on region-sensitive briefs.";
/** Operator note. */
export const regionalSplitterNote: string = "One world, many answers; the splitter asks the right region the right way.";
export const regionalSplitterSpec = {
  id: "regional-splitter",
  name: "Regional Splitter",
  purpose: "Splits gathering by region when answers differ by jurisdiction or market.",
} as const;

export interface RegionalSplitterInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface RegionalSplitterReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function regionalSplitterRun(input: RegionalSplitterInput, at: number): RegionalSplitterReport {
  const lines: string[] = [];
  lines.push(regionalSplitterName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + regionalSplitterMethod);
  return { moduleId: "regional-splitter", lines, at };
}

export function regionalSplitterDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "regional-splitter", purpose: "Splits gathering by region when answers differ by jurisdiction or market.", ready: true };
}
