/** Audit Trio — template key "routing-audit-trio". */
export interface RoutingAuditTrioTemplateSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly sections: readonly { readonly heading: string; readonly prompt: string; readonly required: boolean }[];
  readonly tone: 'meticulous';
  readonly wordBudget: number;
  readonly triggers: readonly string[];
  readonly notes: readonly string[];
}

export const RoutingAuditTrioTemplate_SPEC: RoutingAuditTrioTemplateSpec = {
  key: 'routing-audit-trio',
  name: 'Audit Trio',
  description: "Auditor + archivist + reviewer for hygiene.",
  sections: [
    { heading: "auditor", prompt: "Find issues", required: true },
    { heading: "archivist", prompt: "Plan cleanup", required: true },
    { heading: "agent", prompt: "Report", required: true },
  ],
  tone: 'meticulous' as const,
  wordBudget: 3,
  triggers: ["housekeeping"],
  notes: ["hygiene runs quarterly"],
};

/** Rendered section of the document this template produces. */
export interface RoutingAuditTrioTemplateSection {
  readonly heading: string;
  readonly lines: readonly string[];
}

/** Deterministic render: fill sections from a context map. */
export function routingAuditTrioRender(context: Readonly<Record<string, string>>): { readonly title: string; readonly sections: readonly RoutingAuditTrioTemplateSection[]; readonly wordsUsed: number; readonly trimmed: boolean } {
  const sections: RoutingAuditTrioTemplateSection[] = [];
  let wordsUsed = 0;
  let trimmed = false;
  for (const section of RoutingAuditTrioTemplate_SPEC.sections) {
    const value = context[section.heading] ?? '';
    const lines = value.length > 0
      ? value.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
      : [section.required ? '(still open — answer this)' : '(nothing recorded)'];
    for (const line of lines) wordsUsed += line.split(/\s+/).length;
    if (wordsUsed > RoutingAuditTrioTemplate_SPEC.wordBudget) {
      trimmed = true;
      break;
    }
    sections.push({ heading: section.heading, lines });
  }
  return { title: RoutingAuditTrioTemplate_SPEC.name, sections, wordsUsed, trimmed };
}

/** Missing required sections for a context. */
export function routingAuditTrioMissing(context: Readonly<Record<string, string>>): readonly string[] {
  return RoutingAuditTrioTemplate_SPEC.sections
    .filter((section) => section.required && (context[section.heading] ?? '').trim().length === 0)
    .map((section) => section.heading);
}

/** Fires for a situation tag? */
export function routingAuditTrioFires(situationTags: readonly string[]): boolean {
  return situationTags.some((tag) => RoutingAuditTrioTemplate_SPEC.triggers.includes(tag));
}

export const routingAuditTrioMeta = { key: 'routing-audit-trio', family: 'agent-routing-templates', module: 'Audit Trio (Agents)', version: 6 };
