/** Teach Intro Flow — template key "ob-teach-intro". */
export interface ObTeachIntroTemplateSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly sections: readonly { readonly heading: string; readonly prompt: string; readonly required: boolean }[];
  readonly tone: 'encouraging';
  readonly wordBudget: number;
  readonly triggers: readonly string[];
  readonly notes: readonly string[];
}

export const ObTeachIntroTemplate_SPEC: ObTeachIntroTemplateSpec = {
  key: 'ob-teach-intro',
  name: 'Teach Intro Flow',
  description: "Introduce teach mode with a tiny demo.",
  sections: [
    { heading: "idea", prompt: "One thing you repeat often?", required: true },
    { heading: "demo", prompt: "Record it once", required: true },
    { heading: "install", prompt: "Review and install", required: true },
  ],
  tone: 'encouraging' as const,
  wordBudget: 110,
  triggers: ["first-run"],
  notes: ["teaching is the superpower"],
};

/** Rendered section of the document this template produces. */
export interface ObTeachIntroTemplateSection {
  readonly heading: string;
  readonly lines: readonly string[];
}

/** Deterministic render: fill sections from a context map. */
export function obTeachIntroRender(context: Readonly<Record<string, string>>): { readonly title: string; readonly sections: readonly ObTeachIntroTemplateSection[]; readonly wordsUsed: number; readonly trimmed: boolean } {
  const sections: ObTeachIntroTemplateSection[] = [];
  let wordsUsed = 0;
  let trimmed = false;
  for (const section of ObTeachIntroTemplate_SPEC.sections) {
    const value = context[section.heading] ?? '';
    const lines = value.length > 0
      ? value.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
      : [section.required ? '(still open — answer this)' : '(nothing recorded)'];
    for (const line of lines) wordsUsed += line.split(/\s+/).length;
    if (wordsUsed > ObTeachIntroTemplate_SPEC.wordBudget) {
      trimmed = true;
      break;
    }
    sections.push({ heading: section.heading, lines });
  }
  return { title: ObTeachIntroTemplate_SPEC.name, sections, wordsUsed, trimmed };
}

/** Missing required sections for a context. */
export function obTeachIntroMissing(context: Readonly<Record<string, string>>): readonly string[] {
  return ObTeachIntroTemplate_SPEC.sections
    .filter((section) => section.required && (context[section.heading] ?? '').trim().length === 0)
    .map((section) => section.heading);
}

/** Fires for a situation tag? */
export function obTeachIntroFires(situationTags: readonly string[]): boolean {
  return situationTags.some((tag) => ObTeachIntroTemplate_SPEC.triggers.includes(tag));
}

export const obTeachIntroMeta = { key: 'ob-teach-intro', family: 'onboarding-flows-x', module: 'Teach Intro Flow (Onboarding)', version: 6 };
