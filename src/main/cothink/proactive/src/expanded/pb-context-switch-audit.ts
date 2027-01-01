/**
 * Context Switch Audit (Proactive)
 *
 * Count the fronts; suggest focus.
 *
 */

/** Context Switch Audit — template key "pb-context-switch-audit". */
export interface PbContextSwitchAuditTemplateSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly sections: readonly { readonly heading: string; readonly prompt: string; readonly required: boolean }[];
  readonly tone: 'focused';
  readonly wordBudget: number;
  readonly triggers: readonly string[];
  readonly notes: readonly string[];
}

export const PbContextSwitchAuditTemplate_SPEC: PbContextSwitchAuditTemplateSpec = {
  key: 'pb-context-switch-audit',
  name: 'Context Switch Audit',
  description: "Count the fronts; suggest focus.",
  sections: [
    { heading: "count", prompt: "Count active campaigns", required: true },
    { heading: "pick", prompt: "Pick the one that matters", required: true },
    { heading: "defer", prompt: "Defer the rest politely", required: true },
  ],
  tone: 'focused' as const,
  wordBudget: 90,
  triggers: ["weekly"],
  notes: ["four fronts is three too many"],
};

/** Rendered section of the document this template produces. */
export interface PbContextSwitchAuditTemplateSection {
  readonly heading: string;
  readonly lines: readonly string[];
}

/** Deterministic render: fill sections from a context map. */
export function pbContextSwitchAuditRender(context: Readonly<Record<string, string>>): { readonly title: string; readonly sections: readonly PbContextSwitchAuditTemplateSection[]; readonly wordsUsed: number; readonly trimmed: boolean } {
  const sections: PbContextSwitchAuditTemplateSection[] = [];
  let wordsUsed = 0;
  let trimmed = false;
  for (const section of PbContextSwitchAuditTemplate_SPEC.sections) {
    const value = context[section.heading] ?? '';
    const lines = value.length > 0
      ? value.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
      : [section.required ? '(still open — answer this)' : '(nothing recorded)'];
    for (const line of lines) wordsUsed += line.split(/\s+/).length;
    if (wordsUsed > PbContextSwitchAuditTemplate_SPEC.wordBudget) {
      trimmed = true;
      break;
    }
    sections.push({ heading: section.heading, lines });
  }
  return { title: PbContextSwitchAuditTemplate_SPEC.name, sections, wordsUsed, trimmed };
}

/** Missing required sections for a context. */
export function pbContextSwitchAuditMissing(context: Readonly<Record<string, string>>): readonly string[] {
  return PbContextSwitchAuditTemplate_SPEC.sections
    .filter((section) => section.required && (context[section.heading] ?? '').trim().length === 0)
    .map((section) => section.heading);
}

/** Fires for a situation tag? */
export function pbContextSwitchAuditFires(situationTags: readonly string[]): boolean {
  return situationTags.some((tag) => PbContextSwitchAuditTemplate_SPEC.triggers.includes(tag));
}

export const pbContextSwitchAuditMeta = { key: 'pb-context-switch-audit', family: 'proactive-playbooks-x', module: 'Context Switch Audit (Proactive)', version: 6 };
