/** Privacy Tour Flow — template key "ob-privacy-tour". */
export interface ObPrivacyTourTemplateSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly sections: readonly { readonly heading: string; readonly prompt: string; readonly required: boolean }[];
  readonly tone: 'protective';
  readonly wordBudget: number;
  readonly triggers: readonly string[];
  readonly notes: readonly string[];
}

export const ObPrivacyTourTemplate_SPEC: ObPrivacyTourTemplateSpec = {
  key: 'ob-privacy-tour',
  name: 'Privacy Tour Flow',
  description: "Show where data lives and how deletion works.",
  sections: [
    { heading: "storage", prompt: "Where state lives", required: true },
    { heading: "deletion", prompt: "Delete-a-day demo", required: true },
    { heading: "ports", prompt: "How to export", required: true },
  ],
  tone: 'protective' as const,
  wordBudget: 130,
  triggers: ["first-run"],
  notes: ["trust is shown, not claimed"],
};

/** Rendered section of the document this template produces. */
export interface ObPrivacyTourTemplateSection {
  readonly heading: string;
  readonly lines: readonly string[];
}

/** Deterministic render: fill sections from a context map. */
export function obPrivacyTourRender(context: Readonly<Record<string, string>>): { readonly title: string; readonly sections: readonly ObPrivacyTourTemplateSection[]; readonly wordsUsed: number; readonly trimmed: boolean } {
  const sections: ObPrivacyTourTemplateSection[] = [];
  let wordsUsed = 0;
  let trimmed = false;
  for (const section of ObPrivacyTourTemplate_SPEC.sections) {
    const value = context[section.heading] ?? '';
    const lines = value.length > 0
      ? value.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
      : [section.required ? '(still open — answer this)' : '(nothing recorded)'];
    for (const line of lines) wordsUsed += line.split(/\s+/).length;
    if (wordsUsed > ObPrivacyTourTemplate_SPEC.wordBudget) {
      trimmed = true;
      break;
    }
    sections.push({ heading: section.heading, lines });
  }
  return { title: ObPrivacyTourTemplate_SPEC.name, sections, wordsUsed, trimmed };
}

/** Missing required sections for a context. */
export function obPrivacyTourMissing(context: Readonly<Record<string, string>>): readonly string[] {
  return ObPrivacyTourTemplate_SPEC.sections
    .filter((section) => section.required && (context[section.heading] ?? '').trim().length === 0)
    .map((section) => section.heading);
}

/** Fires for a situation tag? */
export function obPrivacyTourFires(situationTags: readonly string[]): boolean {
  return situationTags.some((tag) => ObPrivacyTourTemplate_SPEC.triggers.includes(tag));
}

export const obPrivacyTourMeta = { key: 'ob-privacy-tour', family: 'onboarding-flows-x', module: 'Privacy Tour Flow (Onboarding)', version: 6 };
