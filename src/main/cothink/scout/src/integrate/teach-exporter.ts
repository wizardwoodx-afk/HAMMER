/** Display name. */
export const teachExporterName: string = "Teach Exporter";
/** What this integrate module does. */
export const teachExporterPurpose: string = "Exports reusable research recipes from completed briefs.";
/** How it works, in prose. */
export const teachExporterMethod: string = "Recipes: the plan, budget, and stop rules that produced a good brief.";
/** How it typically mis-fires, in prose. */
export const teachExporterFailureMode: string = "Recipes overfit to one brief; the exporter generalizes with stated limits.";
/** Operator note. */
export const teachExporterNote: string = "A good research run is a teachable procedure; export it for the next one.";
export const teachExporterSpec = {
  id: "teach-exporter",
  name: "Teach Exporter",
  purpose: "Exports reusable research recipes from completed briefs.",
} as const;

export interface TeachExporterInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface TeachExporterReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function teachExporterRun(input: TeachExporterInput, at: number): TeachExporterReport {
  const lines: string[] = [];
  lines.push(teachExporterName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + teachExporterMethod);
  return { moduleId: "teach-exporter", lines, at };
}

export function teachExporterDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "teach-exporter", purpose: "Exports reusable research recipes from completed briefs.", ready: true };
}
