/** Research Duo Roles — template key "routing-research-duo". */
export interface RoutingResearchDuoTemplateSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly sections: readonly { readonly heading: string; readonly prompt: string; readonly required: boolean }[];
  readonly tone: 'rigorous';
  readonly wordBudget: number;
  readonly triggers: readonly string[];
  readonly notes: readonly string[];
}

export const RoutingResearchDuoTemplate_SPEC: RoutingResearchDuoTemplateSpec = {
  key: 'routing-research-duo',
  name: 'Research Duo Roles',
  description: "Researcher + reviewer for fact-heavy asks.",
  sections: [
    { heading: "researcher", prompt: "Gather", required: true },
    { heading: "reviewer", prompt: "Verify", required: true },
    { heading: "agent", prompt: "Synthesize", required: true },
  ],
  tone: 'rigorous' as const,
  wordBudget: 3,
  triggers: ["research"],
  notes: ["small agents, sharp roles"],
};

/** Rendered section of the document this template produces. */
export interface RoutingResearchDuoTemplateSection {
  readonly heading: string;
  readonly lines: readonly string[];
}

/** Deterministic render: fill sections from a context map. */
export function routingResearchDuoRender(context: Readonly<Record<string, string>>): { readonly title: string; readonly sections: readonly RoutingResearchDuoTemplateSection[]; readonly wordsUsed: number; readonly trimmed: boolean } {
  const sections: RoutingResearchDuoTemplateSection[] = [];
  let wordsUsed = 0;
  let trimmed = false;
  for (const section of RoutingResearchDuoTemplate_SPEC.sections) {
    const value = context[section.heading] ?? '';
    const lines = value.length > 0
      ? value.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
      : [section.required ? '(still open — answer this)' : '(nothing recorded)'];
    for (const line of lines) wordsUsed += line.split(/\s+/).length;
    if (wordsUsed > RoutingResearchDuoTemplate_SPEC.wordBudget) {
      trimmed = true;
      break;
    }
    sections.push({ heading: section.heading, lines });
  }
  return { title: RoutingResearchDuoTemplate_SPEC.name, sections, wordsUsed, trimmed };
}

/** Missing required sections for a context. */
export function routingResearchDuoMissing(context: Readonly<Record<string, string>>): readonly string[] {
  return RoutingResearchDuoTemplate_SPEC.sections
    .filter((section) => section.required && (context[section.heading] ?? '').trim().length === 0)
    .map((section) => section.heading);
}

/** Fires for a situation tag? */
export function routingResearchDuoFires(situationTags: readonly string[]): boolean {
  return situationTags.some((tag) => RoutingResearchDuoTemplate_SPEC.triggers.includes(tag));
}

export const routingResearchDuoMeta = { key: 'routing-research-duo', family: 'agent-routing-templates', module: 'Research Duo Roles (Agents)', version: 6 };
