/** Welcome Flow Template — template key "ob-welcome". */
export interface ObWelcomeTemplateSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly sections: readonly { readonly heading: string; readonly prompt: string; readonly required: boolean }[];
  readonly tone: 'welcoming';
  readonly wordBudget: number;
  readonly triggers: readonly string[];
  readonly notes: readonly string[];
}

export const ObWelcomeTemplate_SPEC: ObWelcomeTemplateSpec = {
  key: 'ob-welcome',
  name: 'Welcome Flow Template',
  description: "The first conversation: what this engine is.",
  sections: [
    { heading: "intro", prompt: "What this engine is, in two sentences", required: true },
    { heading: "promise", prompt: "What it will never do", required: true },
    { heading: "first-step", prompt: "The single first step", required: true },
  ],
  tone: 'welcoming' as const,
  wordBudget: 120,
  triggers: ["first-run"],
  notes: ["honest about limits"],
};

/** Rendered section of the document this template produces. */
export interface ObWelcomeTemplateSection {
  readonly heading: string;
  readonly lines: readonly string[];
}

/** Deterministic render: fill sections from a context map. */
export function obWelcomeRender(context: Readonly<Record<string, string>>): { readonly title: string; readonly sections: readonly ObWelcomeTemplateSection[]; readonly wordsUsed: number; readonly trimmed: boolean } {
  const sections: ObWelcomeTemplateSection[] = [];
  let wordsUsed = 0;
  let trimmed = false;
  for (const section of ObWelcomeTemplate_SPEC.sections) {
    const value = context[section.heading] ?? '';
    const lines = value.length > 0
      ? value.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
      : [section.required ? '(still open — answer this)' : '(nothing recorded)'];
    for (const line of lines) wordsUsed += line.split(/\s+/).length;
    if (wordsUsed > ObWelcomeTemplate_SPEC.wordBudget) {
      trimmed = true;
      break;
    }
    sections.push({ heading: section.heading, lines });
  }
  return { title: ObWelcomeTemplate_SPEC.name, sections, wordsUsed, trimmed };
}

/** Missing required sections for a context. */
export function obWelcomeMissing(context: Readonly<Record<string, string>>): readonly string[] {
  return ObWelcomeTemplate_SPEC.sections
    .filter((section) => section.required && (context[section.heading] ?? '').trim().length === 0)
    .map((section) => section.heading);
}

/** Fires for a situation tag? */
export function obWelcomeFires(situationTags: readonly string[]): boolean {
  return situationTags.some((tag) => ObWelcomeTemplate_SPEC.triggers.includes(tag));
}

export const obWelcomeMeta = { key: 'ob-welcome', family: 'onboarding-flows-x', module: 'Welcome Flow Template (Onboarding)', version: 6 };
