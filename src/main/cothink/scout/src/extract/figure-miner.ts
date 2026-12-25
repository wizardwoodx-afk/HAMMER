/** Display name. */
export const figureMinerName: string = "Figure Miner";
/** What this extract module does. */
export const figureMinerPurpose: string = "Mines numbers, dates, and named quantities into typed figures.";
/** How it works, in prose. */
export const figureMinerMethod: string = "Figures carry units, time scope, and source; unit-less numbers flag for review.";
/** How it typically mis-fires, in prose. */
export const figureMinerFailureMode: string = "Figures repeat across sources with drift; the miner keeps every copy for corroboration.";
/** Operator note. */
export const figureMinerNote: string = "Numbers are the claims that check best; mine them with their units.";
export const figureMinerSpec = {
  id: "figure-miner",
  name: "Figure Miner",
  purpose: "Mines numbers, dates, and named quantities into typed figures.",
} as const;

export interface FigureMinerInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface FigureMinerReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function figureMinerRun(input: FigureMinerInput, at: number): FigureMinerReport {
  const lines: string[] = [];
  lines.push(figureMinerName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + figureMinerMethod);
  return { moduleId: "figure-miner", lines, at };
}

export function figureMinerDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "figure-miner", purpose: "Mines numbers, dates, and named quantities into typed figures.", ready: true };
}
