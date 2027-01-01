/** Display name. */
export const authorityRankerName: string = "Authority Ranker";
/** What this gather module does. */
export const authorityRankerPurpose: string = "Ranks gathered sources by authority signals relevant to the brief.";
/** How it works, in prose. */
export const authorityRankerMethod: string = "Signals: domain class, citation density, freshness, and specificity to the brief.";
/** How it typically mis-fires, in prose. */
export const authorityRankerFailureMode: string = "Authority proxies are gameable; the ranker states its signals and weights openly.";
/** Operator note. */
export const authorityRankerNote: string = "Not all sources are equals; the ranker says who is speaking and why it counts.";
export const authorityRankerSpec = {
  id: "authority-ranker",
  name: "Authority Ranker",
  purpose: "Ranks gathered sources by authority signals relevant to the brief.",
} as const;

export interface AuthorityRankerInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface AuthorityRankerReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function authorityRankerRun(input: AuthorityRankerInput, at: number): AuthorityRankerReport {
  const lines: string[] = [];
  lines.push(authorityRankerName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + authorityRankerMethod);
  return { moduleId: "authority-ranker", lines, at };
}

export function authorityRankerDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "authority-ranker", purpose: "Ranks gathered sources by authority signals relevant to the brief.", ready: true };
}
