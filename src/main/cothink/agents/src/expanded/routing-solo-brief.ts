/** Solo Brief Mode — template key "routing-solo-brief". */
export interface RoutingSoloBriefTemplateSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly sections: readonly { readonly heading: string; readonly prompt: string; readonly required: boolean }[];
  readonly tone: 'fast';
  readonly wordBudget: number;
  readonly triggers: readonly string[];
  readonly notes: readonly string[];
}

export const RoutingSoloBriefTemplate_SPEC: RoutingSoloBriefTemplateSpec = {
  key: 'routing-solo-brief',
  name: 'Solo Brief Mode',
  description: "One role, fast answers.",
  sections: [
    { heading: "planner", prompt: "Answer directly", required: true },
  ],
  tone: 'fast' as const,
  wordBudget: 1,
  triggers: ["quick"],
  notes: ["speed over breadth"],
};

/** Rendered section of the document this template produces. */
export interface RoutingSoloBriefTemplateSection {
  readonly heading: string;
  readonly lines: readonly string[];
}

/** Deterministic render: fill sections from a context map. */
export function routingSoloBriefRender(context: Readonly<Record<string, string>>): { readonly title: string; readonly sections: readonly RoutingSoloBriefTemplateSection[]; readonly wordsUsed: number; readonly trimmed: boolean } {
  const sections: RoutingSoloBriefTemplateSection[] = [];
  let wordsUsed = 0;
  let trimmed = false;
  for (const section of RoutingSoloBriefTemplate_SPEC.sections) {
    const value = context[section.heading] ?? '';
    const lines = value.length > 0
      ? value.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
      : [section.required ? '(still open — answer this)' : '(nothing recorded)'];
    for (const line of lines) wordsUsed += line.split(/\s+/).length;
    if (wordsUsed > RoutingSoloBriefTemplate_SPEC.wordBudget) {
      trimmed = true;
      break;
    }
    sections.push({ heading: section.heading, lines });
  }
  return { title: RoutingSoloBriefTemplate_SPEC.name, sections, wordsUsed, trimmed };
}

/** Missing required sections for a context. */
export function routingSoloBriefMissing(context: Readonly<Record<string, string>>): readonly string[] {
  return RoutingSoloBriefTemplate_SPEC.sections
    .filter((section) => section.required && (context[section.heading] ?? '').trim().length === 0)
    .map((section) => section.heading);
}

/** Fires for a situation tag? */
export function routingSoloBriefFires(situationTags: readonly string[]): boolean {
  return situationTags.some((tag) => RoutingSoloBriefTemplate_SPEC.triggers.includes(tag));
}

export const routingSoloBriefMeta = { key: 'routing-solo-brief', family: 'agent-routing-templates', module: 'Solo Brief Mode (Agents)', version: 6 };
