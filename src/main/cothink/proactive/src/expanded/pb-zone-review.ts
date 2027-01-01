/**
 * Zone Review Playbook (Proactive)
 *
 * Quarterly forbidden-zone review.
 *
 */

/** Zone Review Playbook — template key "pb-zone-review". */
export interface PbZoneReviewTemplateSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly sections: readonly { readonly heading: string; readonly prompt: string; readonly required: boolean }[];
  readonly tone: 'vigilant';
  readonly wordBudget: number;
  readonly triggers: readonly string[];
  readonly notes: readonly string[];
}

export const PbZoneReviewTemplate_SPEC: PbZoneReviewTemplateSpec = {
  key: 'pb-zone-review',
  name: 'Zone Review Playbook',
  description: "Quarterly forbidden-zone review.",
  sections: [
    { heading: "list", prompt: "List active zones", required: true },
    { heading: "hits", prompt: "Zone hits this quarter", required: true },
    { heading: "adjust", prompt: "Adjust with intent", required: true },
  ],
  tone: 'vigilant' as const,
  wordBudget: 120,
  triggers: ["quarterly"],
  notes: ["zones change deliberately"],
};

/** Rendered section of the document this template produces. */
export interface PbZoneReviewTemplateSection {
  readonly heading: string;
  readonly lines: readonly string[];
}

/** Deterministic render: fill sections from a context map. */
export function pbZoneReviewRender(context: Readonly<Record<string, string>>): { readonly title: string; readonly sections: readonly PbZoneReviewTemplateSection[]; readonly wordsUsed: number; readonly trimmed: boolean } {
  const sections: PbZoneReviewTemplateSection[] = [];
  let wordsUsed = 0;
  let trimmed = false;
  for (const section of PbZoneReviewTemplate_SPEC.sections) {
    const value = context[section.heading] ?? '';
    const lines = value.length > 0
      ? value.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
      : [section.required ? '(still open — answer this)' : '(nothing recorded)'];
    for (const line of lines) wordsUsed += line.split(/\s+/).length;
    if (wordsUsed > PbZoneReviewTemplate_SPEC.wordBudget) {
      trimmed = true;
      break;
    }
    sections.push({ heading: section.heading, lines });
  }
  return { title: PbZoneReviewTemplate_SPEC.name, sections, wordsUsed, trimmed };
}

/** Missing required sections for a context. */
export function pbZoneReviewMissing(context: Readonly<Record<string, string>>): readonly string[] {
  return PbZoneReviewTemplate_SPEC.sections
    .filter((section) => section.required && (context[section.heading] ?? '').trim().length === 0)
    .map((section) => section.heading);
}

/** Fires for a situation tag? */
export function pbZoneReviewFires(situationTags: readonly string[]): boolean {
  return situationTags.some((tag) => PbZoneReviewTemplate_SPEC.triggers.includes(tag));
}

export const pbZoneReviewMeta = { key: 'pb-zone-review', family: 'proactive-playbooks-x', module: 'Zone Review Playbook (Proactive)', version: 6 };
