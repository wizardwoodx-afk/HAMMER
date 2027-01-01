/**
 * Morning Landing Playbook (Proactive)
 *
 * One landed step before noon, every day.
 *
 */

/** Morning Landing Playbook — template key "pb-morning-landing". */
export interface PbMorningLandingTemplateSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly sections: readonly { readonly heading: string; readonly prompt: string; readonly required: boolean }[];
  readonly tone: 'practical';
  readonly wordBudget: number;
  readonly triggers: readonly string[];
  readonly notes: readonly string[];
}

export const PbMorningLandingTemplate_SPEC: PbMorningLandingTemplateSpec = {
  key: 'pb-morning-landing',
  name: 'Morning Landing Playbook',
  description: "One landed step before noon, every day.",
  sections: [
    { heading: "trigger", prompt: "Morning check-in", required: true },
    { heading: "step", prompt: "Pick the smallest step", required: true },
    { heading: "step", prompt: "Land it", required: true },
    { heading: "mark", prompt: "Mark the landing", required: true },
  ],
  tone: 'practical' as const,
  wordBudget: 80,
  triggers: ["daily"],
  notes: ["momentum before noon"],
};

/** Rendered section of the document this template produces. */
export interface PbMorningLandingTemplateSection {
  readonly heading: string;
  readonly lines: readonly string[];
}

/** Deterministic render: fill sections from a context map. */
export function pbMorningLandingRender(context: Readonly<Record<string, string>>): { readonly title: string; readonly sections: readonly PbMorningLandingTemplateSection[]; readonly wordsUsed: number; readonly trimmed: boolean } {
  const sections: PbMorningLandingTemplateSection[] = [];
  let wordsUsed = 0;
  let trimmed = false;
  for (const section of PbMorningLandingTemplate_SPEC.sections) {
    const value = context[section.heading] ?? '';
    const lines = value.length > 0
      ? value.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
      : [section.required ? '(still open — answer this)' : '(nothing recorded)'];
    for (const line of lines) wordsUsed += line.split(/\s+/).length;
    if (wordsUsed > PbMorningLandingTemplate_SPEC.wordBudget) {
      trimmed = true;
      break;
    }
    sections.push({ heading: section.heading, lines });
  }
  return { title: PbMorningLandingTemplate_SPEC.name, sections, wordsUsed, trimmed };
}

/** Missing required sections for a context. */
export function pbMorningLandingMissing(context: Readonly<Record<string, string>>): readonly string[] {
  return PbMorningLandingTemplate_SPEC.sections
    .filter((section) => section.required && (context[section.heading] ?? '').trim().length === 0)
    .map((section) => section.heading);
}

/** Fires for a situation tag? */
export function pbMorningLandingFires(situationTags: readonly string[]): boolean {
  return situationTags.some((tag) => PbMorningLandingTemplate_SPEC.triggers.includes(tag));
}

export const pbMorningLandingMeta = { key: 'pb-morning-landing', family: 'proactive-playbooks-x', module: 'Morning Landing Playbook (Proactive)', version: 6 };
