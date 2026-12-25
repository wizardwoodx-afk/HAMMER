/** Standard Five Roles — template key "routing-standard-five". */
export interface RoutingStandardFiveTemplateSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly sections: readonly { readonly heading: string; readonly prompt: string; readonly required: boolean }[];
  readonly tone: 'balanced';
  readonly wordBudget: number;
  readonly triggers: readonly string[];
  readonly notes: readonly string[];
}

export const RoutingStandardFiveTemplate_SPEC: RoutingStandardFiveTemplateSpec = {
  key: 'routing-standard-five',
  name: 'Standard Five Roles',
  description: "The default five-role agent.",
  sections: [
    { heading: "planner", prompt: "Structure first", required: true },
    { heading: "researcher", prompt: "Evidence second", required: true },
    { heading: "writer", prompt: "Words third", required: true },
    { heading: "reviewer", prompt: "Check the work", required: true },
    { heading: "agent", prompt: "Speak to the user", required: true },
  ],
  tone: 'balanced' as const,
  wordBudget: 5,
  triggers: ["default"],
  notes: ["only the agent talks"],
};

/** Rendered section of the document this template produces. */
export interface RoutingStandardFiveTemplateSection {
  readonly heading: string;
  readonly lines: readonly string[];
}

/** Deterministic render: fill sections from a context map. */
export function routingStandardFiveRender(context: Readonly<Record<string, string>>): { readonly title: string; readonly sections: readonly RoutingStandardFiveTemplateSection[]; readonly wordsUsed: number; readonly trimmed: boolean } {
  const sections: RoutingStandardFiveTemplateSection[] = [];
  let wordsUsed = 0;
  let trimmed = false;
  for (const section of RoutingStandardFiveTemplate_SPEC.sections) {
    const value = context[section.heading] ?? '';
    const lines = value.length > 0
      ? value.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
      : [section.required ? '(still open — answer this)' : '(nothing recorded)'];
    for (const line of lines) wordsUsed += line.split(/\s+/).length;
    if (wordsUsed > RoutingStandardFiveTemplate_SPEC.wordBudget) {
      trimmed = true;
      break;
    }
    sections.push({ heading: section.heading, lines });
  }
  return { title: RoutingStandardFiveTemplate_SPEC.name, sections, wordsUsed, trimmed };
}

/** Missing required sections for a context. */
export function routingStandardFiveMissing(context: Readonly<Record<string, string>>): readonly string[] {
  return RoutingStandardFiveTemplate_SPEC.sections
    .filter((section) => section.required && (context[section.heading] ?? '').trim().length === 0)
    .map((section) => section.heading);
}

/** Fires for a situation tag? */
export function routingStandardFiveFires(situationTags: readonly string[]): boolean {
  return situationTags.some((tag) => RoutingStandardFiveTemplate_SPEC.triggers.includes(tag));
}

export const routingStandardFiveMeta = { key: 'routing-standard-five', family: 'agent-routing-templates', module: 'Standard Five Roles (Agents)', version: 6 };
