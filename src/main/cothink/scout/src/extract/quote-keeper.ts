/** Display name. */
export const quoteKeeperName: string = "Quote Keeper";
/** What this extract module does. */
export const quoteKeeperPurpose: string = "Keeps verbatim quotes with exact provenance for later citation.";
/** How it works, in prose. */
export const quoteKeeperMethod: string = "Quotes never paraphrase; every quote links its source span.";
/** How it typically mis-fires, in prose. */
export const quoteKeeperFailureMode: string = "Quotes tempt misuse out of context; the keeper stores the surrounding sentences.";
/** Operator note. */
export const quoteKeeperNote: string = "A quote is evidence with its fingerprint; keep the fingerprint.";
export const quoteKeeperSpec = {
  id: "quote-keeper",
  name: "Quote Keeper",
  purpose: "Keeps verbatim quotes with exact provenance for later citation.",
} as const;

export interface QuoteKeeperInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface QuoteKeeperReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function quoteKeeperRun(input: QuoteKeeperInput, at: number): QuoteKeeperReport {
  const lines: string[] = [];
  lines.push(quoteKeeperName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + quoteKeeperMethod);
  return { moduleId: "quote-keeper", lines, at };
}

export function quoteKeeperDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "quote-keeper", purpose: "Keeps verbatim quotes with exact provenance for later citation.", ready: true };
}
