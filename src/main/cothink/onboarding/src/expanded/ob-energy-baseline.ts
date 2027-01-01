/** Energy Baseline Flow — template key "ob-energy-baseline". */
export interface ObEnergyBaselineTemplateSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly sections: readonly { readonly heading: string; readonly prompt: string; readonly required: boolean }[];
  readonly tone: 'gentle';
  readonly wordBudget: number;
  readonly triggers: readonly string[];
  readonly notes: readonly string[];
}

export const ObEnergyBaselineTemplate_SPEC: ObEnergyBaselineTemplateSpec = {
  key: 'ob-energy-baseline',
  name: 'Energy Baseline Flow',
  description: "Set the spoon baseline.",
  sections: [
    { heading: "baseline", prompt: "Spoons on a good day?", required: true },
    { heading: "floor", prompt: "Spoons on a bad day?", required: true },
    { heading: "rhythm", prompt: "When are you sharpest?", required: false },
  ],
  tone: 'gentle' as const,
  wordBudget: 100,
  triggers: ["first-run"],
  notes: ["the model learns from honest numbers"],
};

/** Rendered section of the document this template produces. */
export interface ObEnergyBaselineTemplateSection {
  readonly heading: string;
  readonly lines: readonly string[];
}

/** Deterministic render: fill sections from a context map. */
export function obEnergyBaselineRender(context: Readonly<Record<string, string>>): { readonly title: string; readonly sections: readonly ObEnergyBaselineTemplateSection[]; readonly wordsUsed: number; readonly trimmed: boolean } {
  const sections: ObEnergyBaselineTemplateSection[] = [];
  let wordsUsed = 0;
  let trimmed = false;
  for (const section of ObEnergyBaselineTemplate_SPEC.sections) {
    const value = context[section.heading] ?? '';
    const lines = value.length > 0
      ? value.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
      : [section.required ? '(still open — answer this)' : '(nothing recorded)'];
    for (const line of lines) wordsUsed += line.split(/\s+/).length;
    if (wordsUsed > ObEnergyBaselineTemplate_SPEC.wordBudget) {
      trimmed = true;
      break;
    }
    sections.push({ heading: section.heading, lines });
  }
  return { title: ObEnergyBaselineTemplate_SPEC.name, sections, wordsUsed, trimmed };
}

/** Missing required sections for a context. */
export function obEnergyBaselineMissing(context: Readonly<Record<string, string>>): readonly string[] {
  return ObEnergyBaselineTemplate_SPEC.sections
    .filter((section) => section.required && (context[section.heading] ?? '').trim().length === 0)
    .map((section) => section.heading);
}

/** Fires for a situation tag? */
export function obEnergyBaselineFires(situationTags: readonly string[]): boolean {
  return situationTags.some((tag) => ObEnergyBaselineTemplate_SPEC.triggers.includes(tag));
}

export const obEnergyBaselineMeta = { key: 'ob-energy-baseline', family: 'onboarding-flows-x', module: 'Energy Baseline Flow (Onboarding)', version: 6 };
