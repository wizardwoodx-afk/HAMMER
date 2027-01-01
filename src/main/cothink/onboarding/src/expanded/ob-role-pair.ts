/** Role Pair Flow — template key "ob-role-pair". */
export interface ObRolePairTemplateSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly sections: readonly { readonly heading: string; readonly prompt: string; readonly required: boolean }[];
  readonly tone: 'practical';
  readonly wordBudget: number;
  readonly triggers: readonly string[];
  readonly notes: readonly string[];
}

export const ObRolePairTemplate_SPEC: ObRolePairTemplateSpec = {
  key: 'ob-role-pair',
  name: 'Role Pair Flow',
  description: "Pair the second device.",
  sections: [
    { heading: "device", prompt: "Which device?", required: true },
    { heading: "zones", prompt: "Its forbidden zones", required: true },
    { heading: "test", prompt: "One test task", required: false },
  ],
  tone: 'practical' as const,
  wordBudget: 120,
  triggers: ["routing"],
  notes: ["zones come first"],
};

/** Rendered section of the document this template produces. */
export interface ObRolePairTemplateSection {
  readonly heading: string;
  readonly lines: readonly string[];
}

/** Deterministic render: fill sections from a context map. */
export function obRolePairRender(context: Readonly<Record<string, string>>): { readonly title: string; readonly sections: readonly ObRolePairTemplateSection[]; readonly wordsUsed: number; readonly trimmed: boolean } {
  const sections: ObRolePairTemplateSection[] = [];
  let wordsUsed = 0;
  let trimmed = false;
  for (const section of ObRolePairTemplate_SPEC.sections) {
    const value = context[section.heading] ?? '';
    const lines = value.length > 0
      ? value.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
      : [section.required ? '(still open — answer this)' : '(nothing recorded)'];
    for (const line of lines) wordsUsed += line.split(/\s+/).length;
    if (wordsUsed > ObRolePairTemplate_SPEC.wordBudget) {
      trimmed = true;
      break;
    }
    sections.push({ heading: section.heading, lines });
  }
  return { title: ObRolePairTemplate_SPEC.name, sections, wordsUsed, trimmed };
}

/** Missing required sections for a context. */
export function obRolePairMissing(context: Readonly<Record<string, string>>): readonly string[] {
  return ObRolePairTemplate_SPEC.sections
    .filter((section) => section.required && (context[section.heading] ?? '').trim().length === 0)
    .map((section) => section.heading);
}

/** Fires for a situation tag? */
export function obRolePairFires(situationTags: readonly string[]): boolean {
  return situationTags.some((tag) => ObRolePairTemplate_SPEC.triggers.includes(tag));
}

export const obRolePairMeta = { key: 'ob-role-pair', family: 'onboarding-flows-x', module: 'Role Pair Flow (Onboarding)', version: 6 };
