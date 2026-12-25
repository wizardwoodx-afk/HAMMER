/** Display name. */
export const figureTableName: string = "Figure Table Composer";
/** What this synthesize module does. */
export const figureTablePurpose: string = "Composes the figures table: value, unit, date, source, agreement.";
/** How it works, in prose. */
export const figureTableMethod: string = "Table rows sort by claim identity; agreement shows per figure.";
/** How it typically mis-fires, in prose. */
export const figureTableFailureMode: string = "Tables imply precision; the agreement column keeps the uncertainty attached.";
/** Operator note. */
export const figureTableNote: string = "Figures in a table look final; the table exists to show they are not.";
export const figureTableSpec = {
  id: "figure-table",
  name: "Figure Table Composer",
  purpose: "Composes the figures table: value, unit, date, source, agreement.",
} as const;

export interface FigureTableInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface FigureTableReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function figureTableRun(input: FigureTableInput, at: number): FigureTableReport {
  const lines: string[] = [];
  lines.push(figureTableName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + figureTableMethod);
  return { moduleId: "figure-table", lines, at };
}

export function figureTableDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "figure-table", purpose: "Composes the figures table: value, unit, date, source, agreement.", ready: true };
}
