/** Shipping Squad — template key "routing-shipping-squad". */
export interface RoutingShippingSquadTemplateSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly sections: readonly { readonly heading: string; readonly prompt: string; readonly required: boolean }[];
  readonly tone: 'pragmatic';
  readonly wordBudget: number;
  readonly triggers: readonly string[];
  readonly notes: readonly string[];
}

export const RoutingShippingSquadTemplate_SPEC: RoutingShippingSquadTemplateSpec = {
  key: 'routing-shipping-squad',
  name: 'Shipping Squad',
  description: "Planner + writer + optimizer for shipping.",
  sections: [
    { heading: "planner", prompt: "Plan", required: true },
    { heading: "writer", prompt: "Draft", required: true },
    { heading: "optimizer", prompt: "Trim", required: true },
    { heading: "agent", prompt: "Ship gate", required: true },
  ],
  tone: 'pragmatic' as const,
  wordBudget: 4,
  triggers: ["creative"],
  notes: ["shipping beats polishing"],
};

/** Rendered section of the document this template produces. */
export interface RoutingShippingSquadTemplateSection {
  readonly heading: string;
  readonly lines: readonly string[];
}

/** Deterministic render: fill sections from a context map. */
export function routingShippingSquadRender(context: Readonly<Record<string, string>>): { readonly title: string; readonly sections: readonly RoutingShippingSquadTemplateSection[]; readonly wordsUsed: number; readonly trimmed: boolean } {
  const sections: RoutingShippingSquadTemplateSection[] = [];
  let wordsUsed = 0;
  let trimmed = false;
  for (const section of RoutingShippingSquadTemplate_SPEC.sections) {
    const value = context[section.heading] ?? '';
    const lines = value.length > 0
      ? value.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
      : [section.required ? '(still open — answer this)' : '(nothing recorded)'];
    for (const line of lines) wordsUsed += line.split(/\s+/).length;
    if (wordsUsed > RoutingShippingSquadTemplate_SPEC.wordBudget) {
      trimmed = true;
      break;
    }
    sections.push({ heading: section.heading, lines });
  }
  return { title: RoutingShippingSquadTemplate_SPEC.name, sections, wordsUsed, trimmed };
}

/** Missing required sections for a context. */
export function routingShippingSquadMissing(context: Readonly<Record<string, string>>): readonly string[] {
  return RoutingShippingSquadTemplate_SPEC.sections
    .filter((section) => section.required && (context[section.heading] ?? '').trim().length === 0)
    .map((section) => section.heading);
}

/** Fires for a situation tag? */
export function routingShippingSquadFires(situationTags: readonly string[]): boolean {
  return situationTags.some((tag) => RoutingShippingSquadTemplate_SPEC.triggers.includes(tag));
}

export const routingShippingSquadMeta = { key: 'routing-shipping-squad', family: 'agent-routing-templates', module: 'Shipping Squad (Agents)', version: 6 };
