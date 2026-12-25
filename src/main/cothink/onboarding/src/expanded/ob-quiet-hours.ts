/** Quiet Hours Flow — template key "ob-quiet-hours". */
export interface ObQuietHoursTemplateSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly sections: readonly { readonly heading: string; readonly prompt: string; readonly required: boolean }[];
  readonly tone: 'considered';
  readonly wordBudget: number;
  readonly triggers: readonly string[];
  readonly notes: readonly string[];
}

export const ObQuietHoursTemplate_SPEC: ObQuietHoursTemplateSpec = {
  key: 'ob-quiet-hours',
  name: 'Quiet Hours Flow',
  description: "Choose the quiet window.",
  sections: [
    { heading: "start", prompt: "Quiet from?", required: true },
    { heading: "end", prompt: "Until?", required: true },
    { heading: "critical", prompt: "What still gets through?", required: false },
  ],
  tone: 'considered' as const,
  wordBudget: 90,
  triggers: ["first-run"],
  notes: ["silence is a feature"],
};

/** Rendered section of the document this template produces. */
export interface ObQuietHoursTemplateSection {
  readonly heading: string;
  readonly lines: readonly string[];
}

/** Deterministic render: fill sections from a context map. */
export function obQuietHoursRender(context: Readonly<Record<string, string>>): { readonly title: string; readonly sections: readonly ObQuietHoursTemplateSection[]; readonly wordsUsed: number; readonly trimmed: boolean } {
  const sections: ObQuietHoursTemplateSection[] = [];
  let wordsUsed = 0;
  let trimmed = false;
  for (const section of ObQuietHoursTemplate_SPEC.sections) {
    const value = context[section.heading] ?? '';
    const lines = value.length > 0
      ? value.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
      : [section.required ? '(still open — answer this)' : '(nothing recorded)'];
    for (const line of lines) wordsUsed += line.split(/\s+/).length;
    if (wordsUsed > ObQuietHoursTemplate_SPEC.wordBudget) {
      trimmed = true;
      break;
    }
    sections.push({ heading: section.heading, lines });
  }
  return { title: ObQuietHoursTemplate_SPEC.name, sections, wordsUsed, trimmed };
}

/** Missing required sections for a context. */
export function obQuietHoursMissing(context: Readonly<Record<string, string>>): readonly string[] {
  return ObQuietHoursTemplate_SPEC.sections
    .filter((section) => section.required && (context[section.heading] ?? '').trim().length === 0)
    .map((section) => section.heading);
}

/** Fires for a situation tag? */
export function obQuietHoursFires(situationTags: readonly string[]): boolean {
  return situationTags.some((tag) => ObQuietHoursTemplate_SPEC.triggers.includes(tag));
}

export const obQuietHoursMeta = { key: 'ob-quiet-hours', family: 'onboarding-flows-x', module: 'Quiet Hours Flow (Onboarding)', version: 6 };
