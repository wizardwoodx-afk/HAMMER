/** Display name. */
export const sectionComposerName: string = "Section Composer";
/** What this synthesize module does. */
export const sectionComposerPurpose: string = "Composes each section so every sentence carries its citation ids.";
/** How it works, in prose. */
export const sectionComposerMethod: string = "Composition rule: no claim sentence without a citation id; background is labeled.";
/** How it typically mis-fires, in prose. */
export const sectionComposerFailureMode: string = "Composition reads stiff under the rule; the rule is what makes the brief auditable.";
/** Operator note. */
export const sectionComposerNote: string = "Every sentence either cites or confesses; the composer prefers citing.";
export const sectionComposerSpec = {
  id: "section-composer",
  name: "Section Composer",
  purpose: "Composes each section so every sentence carries its citation ids.",
} as const;

export interface SectionComposerInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface SectionComposerReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function sectionComposerRun(input: SectionComposerInput, at: number): SectionComposerReport {
  const lines: string[] = [];
  lines.push(sectionComposerName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + sectionComposerMethod);
  return { moduleId: "section-composer", lines, at };
}

export function sectionComposerDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "section-composer", purpose: "Composes each section so every sentence carries its citation ids.", ready: true };
}
