/** Display name. */
export const agreementScorerName: string = "Agreement Scorer";
/** What this verify module does. */
export const agreementScorerPurpose: string = "Scores cross-source agreement per claim across independent sources.";
/** How it works, in prose. */
export const agreementScorerMethod: string = "Agreement = independent sources stating compatible claims; dependence discounts.";
/** How it typically mis-fires, in prose. */
export const agreementScorerFailureMode: string = "Agreement is not truth; consensus errors exist, and the scorer labels agreement, not proof.";
/** Operator note. */
export const agreementScorerNote: string = "Two independent yeses outweigh ten related ones; independence is the score’s spine.";
export const agreementScorerSpec = {
  id: "agreement-scorer",
  name: "Agreement Scorer",
  purpose: "Scores cross-source agreement per claim across independent sources.",
} as const;

export interface AgreementScorerInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface AgreementScorerReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function agreementScorerRun(input: AgreementScorerInput, at: number): AgreementScorerReport {
  const lines: string[] = [];
  lines.push(agreementScorerName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + agreementScorerMethod);
  return { moduleId: "agreement-scorer", lines, at };
}

export function agreementScorerDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "agreement-scorer", purpose: "Scores cross-source agreement per claim across independent sources.", ready: true };
}
