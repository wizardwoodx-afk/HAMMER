/** Routing Watch — template key "routing-watch". */
export interface RoutingWatchTemplateSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly sections: readonly { readonly heading: string; readonly prompt: string; readonly required: boolean }[];
  readonly tone: 'vigilant';
  readonly wordBudget: number;
  readonly triggers: readonly string[];
  readonly notes: readonly string[];
}

export const RoutingWatchTemplate_SPEC: RoutingWatchTemplateSpec = {
  key: 'routing-watch',
  name: 'Routing Watch',
  description: "Routing pilot + auditor for device ops.",
  sections: [
    { heading: "routing-pilot", prompt: "Route", required: true },
    { heading: "auditor", prompt: "Check zones", required: true },
    { heading: "agent", prompt: "Report", required: true },
  ],
  tone: 'vigilant' as const,
  wordBudget: 3,
  triggers: ["routing"],
  notes: ["zones double-checked"],
};

/** Rendered section of the document this template produces. */
export interface RoutingWatchTemplateSection {
  readonly heading: string;
  readonly lines: readonly string[];
}

/** Deterministic render: fill sections from a context map. */
export function routingWatchRender(context: Readonly<Record<string, string>>): { readonly title: string; readonly sections: readonly RoutingWatchTemplateSection[]; readonly wordsUsed: number; readonly trimmed: boolean } {
  const sections: RoutingWatchTemplateSection[] = [];
  let wordsUsed = 0;
  let trimmed = false;
  for (const section of RoutingWatchTemplate_SPEC.sections) {
    const value = context[section.heading] ?? '';
    const lines = value.length > 0
      ? value.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
      : [section.required ? '(still open — answer this)' : '(nothing recorded)'];
    for (const line of lines) wordsUsed += line.split(/\s+/).length;
    if (wordsUsed > RoutingWatchTemplate_SPEC.wordBudget) {
      trimmed = true;
      break;
    }
    sections.push({ heading: section.heading, lines });
  }
  return { title: RoutingWatchTemplate_SPEC.name, sections, wordsUsed, trimmed };
}

/** Missing required sections for a context. */
export function routingWatchMissing(context: Readonly<Record<string, string>>): readonly string[] {
  return RoutingWatchTemplate_SPEC.sections
    .filter((section) => section.required && (context[section.heading] ?? '').trim().length === 0)
    .map((section) => section.heading);
}

/** Fires for a situation tag? */
export function routingWatchFires(situationTags: readonly string[]): boolean {
  return situationTags.some((tag) => RoutingWatchTemplate_SPEC.triggers.includes(tag));
}

export const routingWatchMeta = { key: 'routing-watch', family: 'agent-routing-templates', module: 'Routing Watch (Agents)', version: 6 };
