/**
 * Inbox Sweep Playbook (Proactive)
 *
 * Triage to zero decisions, not zero messages.
 *
 */

/** Inbox Sweep Playbook — template key "pb-inbox-sweep". */
export interface PbInboxSweepTemplateSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly sections: readonly { readonly heading: string; readonly prompt: string; readonly required: boolean }[];
  readonly tone: 'practical';
  readonly wordBudget: number;
  readonly triggers: readonly string[];
  readonly notes: readonly string[];
}

export const PbInboxSweepTemplate_SPEC: PbInboxSweepTemplateSpec = {
  key: 'pb-inbox-sweep',
  name: 'Inbox Sweep Playbook',
  description: "Triage to zero decisions, not zero messages.",
  sections: [
    { heading: "sweep", prompt: "Four-way triage", required: true },
    { heading: "defer", prompt: "Deferred items get dates", required: true },
    { heading: "close", prompt: "Close the sweep", required: true },
  ],
  tone: 'practical' as const,
  wordBudget: 100,
  triggers: ["weekly", "daily"],
  notes: ["decisions to zero"],
};

/** Rendered section of the document this template produces. */
export interface PbInboxSweepTemplateSection {
  readonly heading: string;
  readonly lines: readonly string[];
}

/** Deterministic render: fill sections from a context map. */
export function pbInboxSweepRender(context: Readonly<Record<string, string>>): { readonly title: string; readonly sections: readonly PbInboxSweepTemplateSection[]; readonly wordsUsed: number; readonly trimmed: boolean } {
  const sections: PbInboxSweepTemplateSection[] = [];
  let wordsUsed = 0;
  let trimmed = false;
  for (const section of PbInboxSweepTemplate_SPEC.sections) {
    const value = context[section.heading] ?? '';
    const lines = value.length > 0
      ? value.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
      : [section.required ? '(still open — answer this)' : '(nothing recorded)'];
    for (const line of lines) wordsUsed += line.split(/\s+/).length;
    if (wordsUsed > PbInboxSweepTemplate_SPEC.wordBudget) {
      trimmed = true;
      break;
    }
    sections.push({ heading: section.heading, lines });
  }
  return { title: PbInboxSweepTemplate_SPEC.name, sections, wordsUsed, trimmed };
}

/** Missing required sections for a context. */
export function pbInboxSweepMissing(context: Readonly<Record<string, string>>): readonly string[] {
  return PbInboxSweepTemplate_SPEC.sections
    .filter((section) => section.required && (context[section.heading] ?? '').trim().length === 0)
    .map((section) => section.heading);
}

/** Fires for a situation tag? */
export function pbInboxSweepFires(situationTags: readonly string[]): boolean {
  return situationTags.some((tag) => PbInboxSweepTemplate_SPEC.triggers.includes(tag));
}

export const pbInboxSweepMeta = { key: 'pb-inbox-sweep', family: 'proactive-playbooks-x', module: 'Inbox Sweep Playbook (Proactive)', version: 6 };
