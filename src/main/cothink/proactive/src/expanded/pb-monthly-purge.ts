/**
 * Monthly Purge Playbook (Proactive)
 *
 * Prune dead records and stale loops.
 *
 */

/** Monthly Purge Playbook — template key "pb-monthly-purge". */
export interface PbMonthlyPurgeTemplateSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly sections: readonly { readonly heading: string; readonly prompt: string; readonly required: boolean }[];
  readonly tone: 'careful';
  readonly wordBudget: number;
  readonly triggers: readonly string[];
  readonly notes: readonly string[];
}

export const PbMonthlyPurgeTemplate_SPEC: PbMonthlyPurgeTemplateSpec = {
  key: 'pb-monthly-purge',
  name: 'Monthly Purge Playbook',
  description: "Prune dead records and stale loops.",
  sections: [
    { heading: "scan", prompt: "Scan for stale", required: true },
    { heading: "confirm", prompt: "Confirm the deletes", required: true },
    { heading: "purge", prompt: "Purge with log", required: true },
  ],
  tone: 'careful' as const,
  wordBudget: 120,
  triggers: ["monthly"],
  notes: ["memory needs pruning"],
};

/** Rendered section of the document this template produces. */
export interface PbMonthlyPurgeTemplateSection {
  readonly heading: string;
  readonly lines: readonly string[];
}

/** Deterministic render: fill sections from a context map. */
export function pbMonthlyPurgeRender(context: Readonly<Record<string, string>>): { readonly title: string; readonly sections: readonly PbMonthlyPurgeTemplateSection[]; readonly wordsUsed: number; readonly trimmed: boolean } {
  const sections: PbMonthlyPurgeTemplateSection[] = [];
  let wordsUsed = 0;
  let trimmed = false;
  for (const section of PbMonthlyPurgeTemplate_SPEC.sections) {
    const value = context[section.heading] ?? '';
    const lines = value.length > 0
      ? value.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
      : [section.required ? '(still open — answer this)' : '(nothing recorded)'];
    for (const line of lines) wordsUsed += line.split(/\s+/).length;
    if (wordsUsed > PbMonthlyPurgeTemplate_SPEC.wordBudget) {
      trimmed = true;
      break;
    }
    sections.push({ heading: section.heading, lines });
  }
  return { title: PbMonthlyPurgeTemplate_SPEC.name, sections, wordsUsed, trimmed };
}

/** Missing required sections for a context. */
export function pbMonthlyPurgeMissing(context: Readonly<Record<string, string>>): readonly string[] {
  return PbMonthlyPurgeTemplate_SPEC.sections
    .filter((section) => section.required && (context[section.heading] ?? '').trim().length === 0)
    .map((section) => section.heading);
}

/** Fires for a situation tag? */
export function pbMonthlyPurgeFires(situationTags: readonly string[]): boolean {
  return situationTags.some((tag) => PbMonthlyPurgeTemplate_SPEC.triggers.includes(tag));
}

export const pbMonthlyPurgeMeta = { key: 'pb-monthly-purge', family: 'proactive-playbooks-x', module: 'Monthly Purge Playbook (Proactive)', version: 6 };
