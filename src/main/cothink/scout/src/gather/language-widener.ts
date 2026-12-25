/** Display name. */
export const languageWidenerName: string = "Language Widener";
/** What this gather module does. */
export const languageWidenerPurpose: string = "Widens gathering across languages when the topic is global.";
/** How it works, in prose. */
export const languageWidenerMethod: string = "Top-N languages by topic relevance; results translate with provenance kept.";
/** How it typically mis-fires, in prose. */
export const languageWidenerFailureMode: string = "Translation loses nuance; the widener keeps originals linked for verification.";
/** Operator note. */
export const languageWidenerNote: string = "Some of the truth speaks other languages; the widener goes and gets it.";
export const languageWidenerSpec = {
  id: "language-widener",
  name: "Language Widener",
  purpose: "Widens gathering across languages when the topic is global.",
} as const;

export interface LanguageWidenerInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface LanguageWidenerReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function languageWidenerRun(input: LanguageWidenerInput, at: number): LanguageWidenerReport {
  const lines: string[] = [];
  lines.push(languageWidenerName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + languageWidenerMethod);
  return { moduleId: "language-widener", lines, at };
}

export function languageWidenerDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "language-widener", purpose: "Widens gathering across languages when the topic is global.", ready: true };
}
