/**
 * Friday Review Playbook (Proactive)
 *
 * Close the week: wins, stalls, next week’s three.
 *
 */

/** Friday Review Playbook — template key "pb-friday-review". */
export interface PbFridayReviewTemplateSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly sections: readonly { readonly heading: string; readonly prompt: string; readonly required: boolean }[];
  readonly tone: 'reflective';
  readonly wordBudget: number;
  readonly triggers: readonly string[];
  readonly notes: readonly string[];
}

export const PbFridayReviewTemplate_SPEC: PbFridayReviewTemplateSpec = {
  key: 'pb-friday-review',
  name: 'Friday Review Playbook',
  description: "Close the week: wins, stalls, next week’s three.",
  sections: [
    { heading: "wins", prompt: "List the wins", required: true },
    { heading: "stalls", prompt: "Name the stalls", required: true },
    { heading: "three", prompt: "Pick next week’s three", required: true },
  ],
  tone: 'reflective' as const,
  wordBudget: 160,
  triggers: ["weekly"],
  notes: ["the week gets a verdict"],
};

/** Rendered section of the document this template produces. */
export interface PbFridayReviewTemplateSection {
  readonly heading: string;
  readonly lines: readonly string[];
}

/** Deterministic render: fill sections from a context map. */
export function pbFridayReviewRender(context: Readonly<Record<string, string>>): { readonly title: string; readonly sections: readonly PbFridayReviewTemplateSection[]; readonly wordsUsed: number; readonly trimmed: boolean } {
  const sections: PbFridayReviewTemplateSection[] = [];
  let wordsUsed = 0;
  let trimmed = false;
  for (const section of PbFridayReviewTemplate_SPEC.sections) {
    const value = context[section.heading] ?? '';
    const lines = value.length > 0
      ? value.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
      : [section.required ? '(still open — answer this)' : '(nothing recorded)'];
    for (const line of lines) wordsUsed += line.split(/\s+/).length;
    if (wordsUsed > PbFridayReviewTemplate_SPEC.wordBudget) {
      trimmed = true;
      break;
    }
    sections.push({ heading: section.heading, lines });
  }
  return { title: PbFridayReviewTemplate_SPEC.name, sections, wordsUsed, trimmed };
}

/** Missing required sections for a context. */
export function pbFridayReviewMissing(context: Readonly<Record<string, string>>): readonly string[] {
  return PbFridayReviewTemplate_SPEC.sections
    .filter((section) => section.required && (context[section.heading] ?? '').trim().length === 0)
    .map((section) => section.heading);
}

/** Fires for a situation tag? */
export function pbFridayReviewFires(situationTags: readonly string[]): boolean {
  return situationTags.some((tag) => PbFridayReviewTemplate_SPEC.triggers.includes(tag));
}

export const pbFridayReviewMeta = { key: 'pb-friday-review', family: 'proactive-playbooks-x', module: 'Friday Review Playbook (Proactive)', version: 6 };
