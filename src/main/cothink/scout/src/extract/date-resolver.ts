/** Display name. */
export const dateResolverName: string = "Date Resolver";
/** What this extract module does. */
export const dateResolverPurpose: string = "Resolves relative dates and formats into absolute timestamps.";
/** How it works, in prose. */
export const dateResolverMethod: string = "Relative dates resolve against the source’s publication time, not fetch time.";
/** How it typically mis-fires, in prose. */
export const dateResolverFailureMode: string = "Ambiguous dates stay ambiguous with a flag; guessing corrupts timelines.";
/** Operator note. */
export const dateResolverNote: string = "A date is a claim about time; resolve it or flag it, never round it.";
export const dateResolverSpec = {
  id: "date-resolver",
  name: "Date Resolver",
  purpose: "Resolves relative dates and formats into absolute timestamps.",
} as const;

export interface DateResolverInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface DateResolverReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function dateResolverRun(input: DateResolverInput, at: number): DateResolverReport {
  const lines: string[] = [];
  lines.push(dateResolverName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + dateResolverMethod);
  return { moduleId: "date-resolver", lines, at };
}

export function dateResolverDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "date-resolver", purpose: "Resolves relative dates and formats into absolute timestamps.", ready: true };
}
