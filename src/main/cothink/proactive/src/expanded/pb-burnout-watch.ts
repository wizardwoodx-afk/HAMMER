/**
 * Burnout Watch Playbook (Proactive)
 *
 * Catch quiet burnout early.
 *
 */

/** Burnout Watch Playbook — template key "pb-burnout-watch". */
export interface PbBurnoutWatchTemplateSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly sections: readonly { readonly heading: string; readonly prompt: string; readonly required: boolean }[];
  readonly tone: 'caring';
  readonly wordBudget: number;
  readonly triggers: readonly string[];
  readonly notes: readonly string[];
}

export const PbBurnoutWatchTemplate_SPEC: PbBurnoutWatchTemplateSpec = {
  key: 'pb-burnout-watch',
  name: 'Burnout Watch Playbook',
  description: "Catch quiet burnout early.",
  sections: [
    { heading: "signals", prompt: "Watch session shape", required: true },
    { heading: "ask", prompt: "Ask kindly", required: true },
    { heading: "protect", prompt: "Protect a rest day", required: true },
  ],
  tone: 'caring' as const,
  wordBudget: 90,
  triggers: ["health"],
  notes: ["shape reveals what words hide"],
};

/** Rendered section of the document this template produces. */
export interface PbBurnoutWatchTemplateSection {
  readonly heading: string;
  readonly lines: readonly string[];
}

/** Deterministic render: fill sections from a context map. */
export function pbBurnoutWatchRender(context: Readonly<Record<string, string>>): { readonly title: string; readonly sections: readonly PbBurnoutWatchTemplateSection[]; readonly wordsUsed: number; readonly trimmed: boolean } {
  const sections: PbBurnoutWatchTemplateSection[] = [];
  let wordsUsed = 0;
  let trimmed = false;
  for (const section of PbBurnoutWatchTemplate_SPEC.sections) {
    const value = context[section.heading] ?? '';
    const lines = value.length > 0
      ? value.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
      : [section.required ? '(still open — answer this)' : '(nothing recorded)'];
    for (const line of lines) wordsUsed += line.split(/\s+/).length;
    if (wordsUsed > PbBurnoutWatchTemplate_SPEC.wordBudget) {
      trimmed = true;
      break;
    }
    sections.push({ heading: section.heading, lines });
  }
  return { title: PbBurnoutWatchTemplate_SPEC.name, sections, wordsUsed, trimmed };
}

/** Missing required sections for a context. */
export function pbBurnoutWatchMissing(context: Readonly<Record<string, string>>): readonly string[] {
  return PbBurnoutWatchTemplate_SPEC.sections
    .filter((section) => section.required && (context[section.heading] ?? '').trim().length === 0)
    .map((section) => section.heading);
}

/** Fires for a situation tag? */
export function pbBurnoutWatchFires(situationTags: readonly string[]): boolean {
  return situationTags.some((tag) => PbBurnoutWatchTemplate_SPEC.triggers.includes(tag));
}

export const pbBurnoutWatchMeta = { key: 'pb-burnout-watch', family: 'proactive-playbooks-x', module: 'Burnout Watch Playbook (Proactive)', version: 6 };
