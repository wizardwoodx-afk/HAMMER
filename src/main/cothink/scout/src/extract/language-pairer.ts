/** Display name. */
export const languagePairerName: string = "Language Pairer";
/** What this extract module does. */
export const languagePairerPurpose: string = "Pairs translated content with originals so claims carry both.";
/** How it works, in prose. */
export const languagePairerMethod: string = "Translations are claims with a translation flag; originals stay linked.";
/** How it typically mis-fires, in prose. */
export const languagePairerFailureMode: string = "Machine translation shifts meaning; the pairer marks confidence per claim.";
/** Operator note. */
export const languagePairerNote: string = "Cross-language research keeps its honesty by keeping the original at hand.";
export const languagePairerSpec = {
  id: "language-pairer",
  name: "Language Pairer",
  purpose: "Pairs translated content with originals so claims carry both.",
} as const;

export interface LanguagePairerInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface LanguagePairerReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function languagePairerRun(input: LanguagePairerInput, at: number): LanguagePairerReport {
  const lines: string[] = [];
  lines.push(languagePairerName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + languagePairerMethod);
  return { moduleId: "language-pairer", lines, at };
}

export function languagePairerDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "language-pairer", purpose: "Pairs translated content with originals so claims carry both.", ready: true };
}
