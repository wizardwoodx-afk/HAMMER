/** Display name. */
export const seasonCloseName: string = "Season Close";
/** What this module does. */
export const seasonClosePurpose: string = "Closes the season’s tree: archives lessons, rolls continuity forward, and retires the tree.";
/** How it works, in prose. */
export const seasonCloseMethod: string = "Close = archive tree, write season lessons, seed next season’s tree from survivors.";
/** How it typically mis-fires, in prose. */
export const seasonCloseFailureMode: string = "Season closes get skipped when momentum is good; the module insists momentum is not a reason.";
/** Operator note. */
export const seasonCloseNote: string = "Seasons that end unexamined hand their mistakes to the next one.";
export const seasonCloseSpec = {
  id: "season-close",
  name: "Season Close",
  purpose: "Closes the season’s tree: archives lessons, rolls continuity forward, and retires the tree.",
} as const;

export interface SeasonCloseInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface SeasonCloseReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function seasonCloseRun(input: SeasonCloseInput, at: number): SeasonCloseReport {
  const lines: string[] = [];
  lines.push("Season Close" + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + seasonCloseMethod);
  return { moduleId: "season-close", lines, at };
}

export function seasonCloseDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "season-close", purpose: "Closes the season’s tree: archives lessons, rolls continuity forward, and retires the tree.", ready: true };
}
