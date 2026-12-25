/**
 * Energy Check-in Playbook (Proactive)
 *
 * Twice-daily energy asks feed the spoon model.
 *
 */

/** Energy Check-in Playbook — template key "pb-energy-checkin". */
export interface PbEnergyCheckinTemplateSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly sections: readonly { readonly heading: string; readonly prompt: string; readonly required: boolean }[];
  readonly tone: 'gentle';
  readonly wordBudget: number;
  readonly triggers: readonly string[];
  readonly notes: readonly string[];
}

export const PbEnergyCheckinTemplate_SPEC: PbEnergyCheckinTemplateSpec = {
  key: 'pb-energy-checkin',
  name: 'Energy Check-in Playbook',
  description: "Twice-daily energy asks feed the spoon model.",
  sections: [
    { heading: "ask", prompt: "Energy 1..10?", required: true },
    { heading: "adjust", prompt: "Resize the day’s steps", required: true },
    { heading: "note", prompt: "Note the context", required: false },
  ],
  tone: 'gentle' as const,
  wordBudget: 60,
  triggers: ["daily"],
  notes: ["the model eats data"],
};

/** Rendered section of the document this template produces. */
export interface PbEnergyCheckinTemplateSection {
  readonly heading: string;
  readonly lines: readonly string[];
}

/** Deterministic render: fill sections from a context map. */
export function pbEnergyCheckinRender(context: Readonly<Record<string, string>>): { readonly title: string; readonly sections: readonly PbEnergyCheckinTemplateSection[]; readonly wordsUsed: number; readonly trimmed: boolean } {
  const sections: PbEnergyCheckinTemplateSection[] = [];
  let wordsUsed = 0;
  let trimmed = false;
  for (const section of PbEnergyCheckinTemplate_SPEC.sections) {
    const value = context[section.heading] ?? '';
    const lines = value.length > 0
      ? value.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
      : [section.required ? '(still open — answer this)' : '(nothing recorded)'];
    for (const line of lines) wordsUsed += line.split(/\s+/).length;
    if (wordsUsed > PbEnergyCheckinTemplate_SPEC.wordBudget) {
      trimmed = true;
      break;
    }
    sections.push({ heading: section.heading, lines });
  }
  return { title: PbEnergyCheckinTemplate_SPEC.name, sections, wordsUsed, trimmed };
}

/** Missing required sections for a context. */
export function pbEnergyCheckinMissing(context: Readonly<Record<string, string>>): readonly string[] {
  return PbEnergyCheckinTemplate_SPEC.sections
    .filter((section) => section.required && (context[section.heading] ?? '').trim().length === 0)
    .map((section) => section.heading);
}

/** Fires for a situation tag? */
export function pbEnergyCheckinFires(situationTags: readonly string[]): boolean {
  return situationTags.some((tag) => PbEnergyCheckinTemplate_SPEC.triggers.includes(tag));
}

export const pbEnergyCheckinMeta = { key: 'pb-energy-checkin', family: 'proactive-playbooks-x', module: 'Energy Check-in Playbook (Proactive)', version: 6 };
