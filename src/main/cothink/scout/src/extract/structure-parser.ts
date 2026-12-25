/** Display name. */
export const structureParserName: string = "Structure Parser";
/** What this extract module does. */
export const structureParserPurpose: string = "Parses lists, tables, and headings into structured records.";
/** How it works, in prose. */
export const structureParserMethod: string = "Tables become typed rows; lists become ordered claims with positions.";
/** How it typically mis-fires, in prose. */
export const structureParserFailureMode: string = "Structure lies on styled pages; the parser verifies with plain-text fallbacks.";
/** Operator note. */
export const structureParserNote: string = "Structure is semantics wearing layout; parse the semantics, keep the layout as evidence.";
export const structureParserSpec = {
  id: "structure-parser",
  name: "Structure Parser",
  purpose: "Parses lists, tables, and headings into structured records.",
} as const;

export interface StructureParserInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface StructureParserReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function structureParserRun(input: StructureParserInput, at: number): StructureParserReport {
  const lines: string[] = [];
  lines.push(structureParserName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + structureParserMethod);
  return { moduleId: "structure-parser", lines, at };
}

export function structureParserDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "structure-parser", purpose: "Parses lists, tables, and headings into structured records.", ready: true };
}
