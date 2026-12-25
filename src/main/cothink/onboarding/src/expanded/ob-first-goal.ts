/** First Goal Flow — template key "ob-first-goal". */
export interface ObFirstGoalTemplateSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly sections: readonly { readonly heading: string; readonly prompt: string; readonly required: boolean }[];
  readonly tone: 'encouraging';
  readonly wordBudget: number;
  readonly triggers: readonly string[];
  readonly notes: readonly string[];
}

export const ObFirstGoalTemplate_SPEC: ObFirstGoalTemplateSpec = {
  key: 'ob-first-goal',
  name: 'First Goal Flow',
  description: "Capture one real goal with a metric.",
  sections: [
    { heading: "goal", prompt: "Name the goal", required: true },
    { heading: "metric", prompt: "How will we count progress?", required: true },
    { heading: "first-step", prompt: "Today’s smallest step", required: true },
  ],
  tone: 'encouraging' as const,
  wordBudget: 110,
  triggers: ["first-run"],
  notes: ["a goal without a metric is a wish"],
};

/** Rendered section of the document this template produces. */
export interface ObFirstGoalTemplateSection {
  readonly heading: string;
  readonly lines: readonly string[];
}

/** Deterministic render: fill sections from a context map. */
export function obFirstGoalRender(context: Readonly<Record<string, string>>): { readonly title: string; readonly sections: readonly ObFirstGoalTemplateSection[]; readonly wordsUsed: number; readonly trimmed: boolean } {
  const sections: ObFirstGoalTemplateSection[] = [];
  let wordsUsed = 0;
  let trimmed = false;
  for (const section of ObFirstGoalTemplate_SPEC.sections) {
    const value = context[section.heading] ?? '';
    const lines = value.length > 0
      ? value.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
      : [section.required ? '(still open — answer this)' : '(nothing recorded)'];
    for (const line of lines) wordsUsed += line.split(/\s+/).length;
    if (wordsUsed > ObFirstGoalTemplate_SPEC.wordBudget) {
      trimmed = true;
      break;
    }
    sections.push({ heading: section.heading, lines });
  }
  return { title: ObFirstGoalTemplate_SPEC.name, sections, wordsUsed, trimmed };
}

/** Missing required sections for a context. */
export function obFirstGoalMissing(context: Readonly<Record<string, string>>): readonly string[] {
  return ObFirstGoalTemplate_SPEC.sections
    .filter((section) => section.required && (context[section.heading] ?? '').trim().length === 0)
    .map((section) => section.heading);
}

/** Fires for a situation tag? */
export function obFirstGoalFires(situationTags: readonly string[]): boolean {
  return situationTags.some((tag) => ObFirstGoalTemplate_SPEC.triggers.includes(tag));
}

export const obFirstGoalMeta = { key: 'ob-first-goal', family: 'onboarding-flows-x', module: 'First Goal Flow (Onboarding)', version: 6 };
