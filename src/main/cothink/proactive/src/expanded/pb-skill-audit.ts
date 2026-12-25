/**
 * Skill Audit Playbook (Proactive)
 *
 * Quarterly review of installed skills.
 *
 */

/** Skill Audit Playbook — template key "pb-skill-audit". */
export interface PbSkillAuditTemplateSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly sections: readonly { readonly heading: string; readonly prompt: string; readonly required: boolean }[];
  readonly tone: 'practical';
  readonly wordBudget: number;
  readonly triggers: readonly string[];
  readonly notes: readonly string[];
}

export const PbSkillAuditTemplate_SPEC: PbSkillAuditTemplateSpec = {
  key: 'pb-skill-audit',
  name: 'Skill Audit Playbook',
  description: "Quarterly review of installed skills.",
  sections: [
    { heading: "list", prompt: "List installed skills", required: true },
    { heading: "usage", prompt: "Usage since last audit", required: true },
    { heading: "cull", prompt: "Cull the dormant", required: true },
  ],
  tone: 'practical' as const,
  wordBudget: 140,
  triggers: ["quarterly"],
  notes: ["dormant skills retire"],
};

/** Rendered section of the document this template produces. */
export interface PbSkillAuditTemplateSection {
  readonly heading: string;
  readonly lines: readonly string[];
}

/** Deterministic render: fill sections from a context map. */
export function pbSkillAuditRender(context: Readonly<Record<string, string>>): { readonly title: string; readonly sections: readonly PbSkillAuditTemplateSection[]; readonly wordsUsed: number; readonly trimmed: boolean } {
  const sections: PbSkillAuditTemplateSection[] = [];
  let wordsUsed = 0;
  let trimmed = false;
  for (const section of PbSkillAuditTemplate_SPEC.sections) {
    const value = context[section.heading] ?? '';
    const lines = value.length > 0
      ? value.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
      : [section.required ? '(still open — answer this)' : '(nothing recorded)'];
    for (const line of lines) wordsUsed += line.split(/\s+/).length;
    if (wordsUsed > PbSkillAuditTemplate_SPEC.wordBudget) {
      trimmed = true;
      break;
    }
    sections.push({ heading: section.heading, lines });
  }
  return { title: PbSkillAuditTemplate_SPEC.name, sections, wordsUsed, trimmed };
}

/** Missing required sections for a context. */
export function pbSkillAuditMissing(context: Readonly<Record<string, string>>): readonly string[] {
  return PbSkillAuditTemplate_SPEC.sections
    .filter((section) => section.required && (context[section.heading] ?? '').trim().length === 0)
    .map((section) => section.heading);
}

/** Fires for a situation tag? */
export function pbSkillAuditFires(situationTags: readonly string[]): boolean {
  return situationTags.some((tag) => PbSkillAuditTemplate_SPEC.triggers.includes(tag));
}

export const pbSkillAuditMeta = { key: 'pb-skill-audit', family: 'proactive-playbooks-x', module: 'Skill Audit Playbook (Proactive)', version: 6 };
