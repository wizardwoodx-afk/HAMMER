/**
 * Onboarding Nudge Playbook (Proactive)
 *
 * First-week nudges for new users.
 *
 */

/** Onboarding Nudge Playbook — template key "pb-onboarding-nudge". */
export interface PbOnboardingNudgeTemplateSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly sections: readonly { readonly heading: string; readonly prompt: string; readonly required: boolean }[];
  readonly tone: 'welcoming';
  readonly wordBudget: number;
  readonly triggers: readonly string[];
  readonly notes: readonly string[];
}

export const PbOnboardingNudgeTemplate_SPEC: PbOnboardingNudgeTemplateSpec = {
  key: 'pb-onboarding-nudge',
  name: 'Onboarding Nudge Playbook',
  description: "First-week nudges for new users.",
  sections: [
    { heading: "greet", prompt: "Explain the loop", required: true },
    { heading: "first-goal", prompt: "Capture the first goal", required: true },
    { heading: "first-capture", prompt: "First ambient grant", required: true },
  ],
  tone: 'welcoming' as const,
  wordBudget: 100,
  triggers: ["onboarding"],
  notes: ["first week sets habits"],
};

/** Rendered section of the document this template produces. */
export interface PbOnboardingNudgeTemplateSection {
  readonly heading: string;
  readonly lines: readonly string[];
}

/** Deterministic render: fill sections from a context map. */
export function pbOnboardingNudgeRender(context: Readonly<Record<string, string>>): { readonly title: string; readonly sections: readonly PbOnboardingNudgeTemplateSection[]; readonly wordsUsed: number; readonly trimmed: boolean } {
  const sections: PbOnboardingNudgeTemplateSection[] = [];
  let wordsUsed = 0;
  let trimmed = false;
  for (const section of PbOnboardingNudgeTemplate_SPEC.sections) {
    const value = context[section.heading] ?? '';
    const lines = value.length > 0
      ? value.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
      : [section.required ? '(still open — answer this)' : '(nothing recorded)'];
    for (const line of lines) wordsUsed += line.split(/\s+/).length;
    if (wordsUsed > PbOnboardingNudgeTemplate_SPEC.wordBudget) {
      trimmed = true;
      break;
    }
    sections.push({ heading: section.heading, lines });
  }
  return { title: PbOnboardingNudgeTemplate_SPEC.name, sections, wordsUsed, trimmed };
}

/** Missing required sections for a context. */
export function pbOnboardingNudgeMissing(context: Readonly<Record<string, string>>): readonly string[] {
  return PbOnboardingNudgeTemplate_SPEC.sections
    .filter((section) => section.required && (context[section.heading] ?? '').trim().length === 0)
    .map((section) => section.heading);
}

/** Fires for a situation tag? */
export function pbOnboardingNudgeFires(situationTags: readonly string[]): boolean {
  return situationTags.some((tag) => PbOnboardingNudgeTemplate_SPEC.triggers.includes(tag));
}

export const pbOnboardingNudgeMeta = { key: 'pb-onboarding-nudge', family: 'proactive-playbooks-x', module: 'Onboarding Nudge Playbook (Proactive)', version: 6 };
