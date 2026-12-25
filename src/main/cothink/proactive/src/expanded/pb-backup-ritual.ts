/**
 * Backup Ritual Playbook (Proactive)
 *
 * Monthly backup verification.
 *
 */

/** Backup Ritual Playbook — template key "pb-backup-ritual". */
export interface PbBackupRitualTemplateSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly sections: readonly { readonly heading: string; readonly prompt: string; readonly required: boolean }[];
  readonly tone: 'steady';
  readonly wordBudget: number;
  readonly triggers: readonly string[];
  readonly notes: readonly string[];
}

export const PbBackupRitualTemplate_SPEC: PbBackupRitualTemplateSpec = {
  key: 'pb-backup-ritual',
  name: 'Backup Ritual Playbook',
  description: "Monthly backup verification.",
  sections: [
    { heading: "run", prompt: "Run the backup", required: true },
    { heading: "verify", prompt: "Verify a restore", required: true },
    { heading: "log", prompt: "Log the drill", required: true },
  ],
  tone: 'steady' as const,
  wordBudget: 110,
  triggers: ["monthly"],
  notes: ["unverified backups are hopes"],
};

/** Rendered section of the document this template produces. */
export interface PbBackupRitualTemplateSection {
  readonly heading: string;
  readonly lines: readonly string[];
}

/** Deterministic render: fill sections from a context map. */
export function pbBackupRitualRender(context: Readonly<Record<string, string>>): { readonly title: string; readonly sections: readonly PbBackupRitualTemplateSection[]; readonly wordsUsed: number; readonly trimmed: boolean } {
  const sections: PbBackupRitualTemplateSection[] = [];
  let wordsUsed = 0;
  let trimmed = false;
  for (const section of PbBackupRitualTemplate_SPEC.sections) {
    const value = context[section.heading] ?? '';
    const lines = value.length > 0
      ? value.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
      : [section.required ? '(still open — answer this)' : '(nothing recorded)'];
    for (const line of lines) wordsUsed += line.split(/\s+/).length;
    if (wordsUsed > PbBackupRitualTemplate_SPEC.wordBudget) {
      trimmed = true;
      break;
    }
    sections.push({ heading: section.heading, lines });
  }
  return { title: PbBackupRitualTemplate_SPEC.name, sections, wordsUsed, trimmed };
}

/** Missing required sections for a context. */
export function pbBackupRitualMissing(context: Readonly<Record<string, string>>): readonly string[] {
  return PbBackupRitualTemplate_SPEC.sections
    .filter((section) => section.required && (context[section.heading] ?? '').trim().length === 0)
    .map((section) => section.heading);
}

/** Fires for a situation tag? */
export function pbBackupRitualFires(situationTags: readonly string[]): boolean {
  return situationTags.some((tag) => PbBackupRitualTemplate_SPEC.triggers.includes(tag));
}

export const pbBackupRitualMeta = { key: 'pb-backup-ritual', family: 'proactive-playbooks-x', module: 'Backup Ritual Playbook (Proactive)', version: 6 };
