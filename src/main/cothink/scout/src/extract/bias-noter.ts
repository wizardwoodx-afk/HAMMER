/** Display name. */
export const biasNoterName: string = "Bias Noter";
/** What this extract module does. */
export const biasNoterPurpose: string = "Notes likely framing and interest for each source next to its claims.";
/** How it works, in prose. */
export const biasNoterMethod: string = "Interest classes: commercial, advocacy, official, community, academic.";
/** How it typically mis-fires, in prose. */
export const biasNoterFailureMode: string = "Bias notes are not verdicts; they travel with claims so synthesis weighs them.";
/** Operator note. */
export const biasNoterNote: string = "Every source has a seat at the table; the note says which seat.";
export const biasNoterSpec = {
  id: "bias-noter",
  name: "Bias Noter",
  purpose: "Notes likely framing and interest for each source next to its claims.",
} as const;

export interface BiasNoterInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface BiasNoterReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function biasNoterRun(input: BiasNoterInput, at: number): BiasNoterReport {
  const lines: string[] = [];
  lines.push(biasNoterName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + biasNoterMethod);
  return { moduleId: "bias-noter", lines, at };
}

export function biasNoterDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "bias-noter", purpose: "Notes likely framing and interest for each source next to its claims.", ready: true };
}
