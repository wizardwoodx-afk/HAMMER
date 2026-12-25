/**
 * Stall Interview Playbook (Proactive)
 *
 * A five-question stall diagnosis.
 *
 */

/** Stall Interview Playbook — template key "pb-stall-interview". */
export interface PbStallInterviewTemplateSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly sections: readonly { readonly heading: string; readonly prompt: string; readonly required: boolean }[];
  readonly tone: 'curious';
  readonly wordBudget: number;
  readonly triggers: readonly string[];
  readonly notes: readonly string[];
}

export const PbStallInterviewTemplate_SPEC: PbStallInterviewTemplateSpec = {
  key: 'pb-stall-interview',
  name: 'Stall Interview Playbook',
  description: "A five-question stall diagnosis.",
  sections: [
    { heading: "when", prompt: "When did it stall?", required: true },
    { heading: "why", prompt: "Which of the five causes?", required: true },
    { heading: "smallest", prompt: "The smallest next step?", required: true },
  ],
  tone: 'curious' as const,
  wordBudget: 120,
  triggers: ["stall"],
  notes: ["diagnose before prescribing"],
};

/** Rendered section of the document this template produces. */
export interface PbStallInterviewTemplateSection {
  readonly heading: string;
  readonly lines: readonly string[];
}

/** Deterministic render: fill sections from a context map. */
export function pbStallInterviewRender(context: Readonly<Record<string, string>>): { readonly title: string; readonly sections: readonly PbStallInterviewTemplateSection[]; readonly wordsUsed: number; readonly trimmed: boolean } {
  const sections: PbStallInterviewTemplateSection[] = [];
  let wordsUsed = 0;
  let trimmed = false;
  for (const section of PbStallInterviewTemplate_SPEC.sections) {
    const value = context[section.heading] ?? '';
    const lines = value.length > 0
      ? value.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
      : [section.required ? '(still open — answer this)' : '(nothing recorded)'];
    for (const line of lines) wordsUsed += line.split(/\s+/).length;
    if (wordsUsed > PbStallInterviewTemplate_SPEC.wordBudget) {
      trimmed = true;
      break;
    }
    sections.push({ heading: section.heading, lines });
  }
  return { title: PbStallInterviewTemplate_SPEC.name, sections, wordsUsed, trimmed };
}

/** Missing required sections for a context. */
export function pbStallInterviewMissing(context: Readonly<Record<string, string>>): readonly string[] {
  return PbStallInterviewTemplate_SPEC.sections
    .filter((section) => section.required && (context[section.heading] ?? '').trim().length === 0)
    .map((section) => section.heading);
}

/** Fires for a situation tag? */
export function pbStallInterviewFires(situationTags: readonly string[]): boolean {
  return situationTags.some((tag) => PbStallInterviewTemplate_SPEC.triggers.includes(tag));
}

export const pbStallInterviewMeta = { key: 'pb-stall-interview', family: 'proactive-playbooks-x', module: 'Stall Interview Playbook (Proactive)', version: 6 };
