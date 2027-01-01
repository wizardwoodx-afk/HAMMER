/**
 * Deadline Guard Playbook (Proactive)
 *
 * Protect deadlines with shrinking buffers.
 *
 */

/** Deadline Guard Playbook — template key "pb-deadline-guard". */
export interface PbDeadlineGuardTemplateSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly sections: readonly { readonly heading: string; readonly prompt: string; readonly required: boolean }[];
  readonly tone: 'urgent';
  readonly wordBudget: number;
  readonly triggers: readonly string[];
  readonly notes: readonly string[];
}

export const PbDeadlineGuardTemplate_SPEC: PbDeadlineGuardTemplateSpec = {
  key: 'pb-deadline-guard',
  name: 'Deadline Guard Playbook',
  description: "Protect deadlines with shrinking buffers.",
  sections: [
    { heading: "check", prompt: "Days remaining?", required: true },
    { heading: "buffer", prompt: "Buffer shrinks?", required: true },
    { heading: "cut", prompt: "Cut scope before sleep", required: true },
  ],
  tone: 'urgent' as const,
  wordBudget: 100,
  triggers: ["deadline"],
  notes: ["sleep survives deadlines"],
};

/** Rendered section of the document this template produces. */
export interface PbDeadlineGuardTemplateSection {
  readonly heading: string;
  readonly lines: readonly string[];
}

/** Deterministic render: fill sections from a context map. */
export function pbDeadlineGuardRender(context: Readonly<Record<string, string>>): { readonly title: string; readonly sections: readonly PbDeadlineGuardTemplateSection[]; readonly wordsUsed: number; readonly trimmed: boolean } {
  const sections: PbDeadlineGuardTemplateSection[] = [];
  let wordsUsed = 0;
  let trimmed = false;
  for (const section of PbDeadlineGuardTemplate_SPEC.sections) {
    const value = context[section.heading] ?? '';
    const lines = value.length > 0
      ? value.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
      : [section.required ? '(still open — answer this)' : '(nothing recorded)'];
    for (const line of lines) wordsUsed += line.split(/\s+/).length;
    if (wordsUsed > PbDeadlineGuardTemplate_SPEC.wordBudget) {
      trimmed = true;
      break;
    }
    sections.push({ heading: section.heading, lines });
  }
  return { title: PbDeadlineGuardTemplate_SPEC.name, sections, wordsUsed, trimmed };
}

/** Missing required sections for a context. */
export function pbDeadlineGuardMissing(context: Readonly<Record<string, string>>): readonly string[] {
  return PbDeadlineGuardTemplate_SPEC.sections
    .filter((section) => section.required && (context[section.heading] ?? '').trim().length === 0)
    .map((section) => section.heading);
}

/** Fires for a situation tag? */
export function pbDeadlineGuardFires(situationTags: readonly string[]): boolean {
  return situationTags.some((tag) => PbDeadlineGuardTemplate_SPEC.triggers.includes(tag));
}

export const pbDeadlineGuardMeta = { key: 'pb-deadline-guard', family: 'proactive-playbooks-x', module: 'Deadline Guard Playbook (Proactive)', version: 6 };
