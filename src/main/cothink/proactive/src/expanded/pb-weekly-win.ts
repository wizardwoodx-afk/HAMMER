/**
 * Weekly Win Playbook (Proactive)
 *
 * Celebrate one win explicitly.
 *
 */

/** Weekly Win Playbook — template key "pb-weekly-win". */
export interface PbWeeklyWinTemplateSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly sections: readonly { readonly heading: string; readonly prompt: string; readonly required: boolean }[];
  readonly tone: 'celebratory';
  readonly wordBudget: number;
  readonly triggers: readonly string[];
  readonly notes: readonly string[];
}

export const PbWeeklyWinTemplate_SPEC: PbWeeklyWinTemplateSpec = {
  key: 'pb-weekly-win',
  name: 'Weekly Win Playbook',
  description: "Celebrate one win explicitly.",
  sections: [
    { heading: "pick", prompt: "Pick the win", required: true },
    { heading: "mark", prompt: "Mark it properly", required: true },
    { heading: "share", prompt: "Share if wanted", required: false },
  ],
  tone: 'celebratory' as const,
  wordBudget: 70,
  triggers: ["weekly"],
  notes: ["wins need witnesses"],
};

/** Rendered section of the document this template produces. */
export interface PbWeeklyWinTemplateSection {
  readonly heading: string;
  readonly lines: readonly string[];
}

/** Deterministic render: fill sections from a context map. */
export function pbWeeklyWinRender(context: Readonly<Record<string, string>>): { readonly title: string; readonly sections: readonly PbWeeklyWinTemplateSection[]; readonly wordsUsed: number; readonly trimmed: boolean } {
  const sections: PbWeeklyWinTemplateSection[] = [];
  let wordsUsed = 0;
  let trimmed = false;
  for (const section of PbWeeklyWinTemplate_SPEC.sections) {
    const value = context[section.heading] ?? '';
    const lines = value.length > 0
      ? value.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
      : [section.required ? '(still open — answer this)' : '(nothing recorded)'];
    for (const line of lines) wordsUsed += line.split(/\s+/).length;
    if (wordsUsed > PbWeeklyWinTemplate_SPEC.wordBudget) {
      trimmed = true;
      break;
    }
    sections.push({ heading: section.heading, lines });
  }
  return { title: PbWeeklyWinTemplate_SPEC.name, sections, wordsUsed, trimmed };
}

/** Missing required sections for a context. */
export function pbWeeklyWinMissing(context: Readonly<Record<string, string>>): readonly string[] {
  return PbWeeklyWinTemplate_SPEC.sections
    .filter((section) => section.required && (context[section.heading] ?? '').trim().length === 0)
    .map((section) => section.heading);
}

/** Fires for a situation tag? */
export function pbWeeklyWinFires(situationTags: readonly string[]): boolean {
  return situationTags.some((tag) => PbWeeklyWinTemplate_SPEC.triggers.includes(tag));
}

export const pbWeeklyWinMeta = { key: 'pb-weekly-win', family: 'proactive-playbooks-x', module: 'Weekly Win Playbook (Proactive)', version: 6 };
