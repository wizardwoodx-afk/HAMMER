/** First Capture Flow — template key "ob-first-capture". */
export interface ObFirstCaptureTemplateSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly sections: readonly { readonly heading: string; readonly prompt: string; readonly required: boolean }[];
  readonly tone: 'careful';
  readonly wordBudget: number;
  readonly triggers: readonly string[];
  readonly notes: readonly string[];
}

export const ObFirstCaptureTemplate_SPEC: ObFirstCaptureTemplateSpec = {
  key: 'ob-first-capture',
  name: 'First Capture Flow',
  description: "Grant the first ambient surface.",
  sections: [
    { heading: "surface", prompt: "Which surface first?", required: true },
    { heading: "scope", prompt: "Meta or full?", required: true },
    { heading: "revoke", prompt: "How to revoke?", required: true },
  ],
  tone: 'careful' as const,
  wordBudget: 110,
  triggers: ["first-run"],
  notes: ["start with metadata only"],
};

/** Rendered section of the document this template produces. */
export interface ObFirstCaptureTemplateSection {
  readonly heading: string;
  readonly lines: readonly string[];
}

/** Deterministic render: fill sections from a context map. */
export function obFirstCaptureRender(context: Readonly<Record<string, string>>): { readonly title: string; readonly sections: readonly ObFirstCaptureTemplateSection[]; readonly wordsUsed: number; readonly trimmed: boolean } {
  const sections: ObFirstCaptureTemplateSection[] = [];
  let wordsUsed = 0;
  let trimmed = false;
  for (const section of ObFirstCaptureTemplate_SPEC.sections) {
    const value = context[section.heading] ?? '';
    const lines = value.length > 0
      ? value.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
      : [section.required ? '(still open — answer this)' : '(nothing recorded)'];
    for (const line of lines) wordsUsed += line.split(/\s+/).length;
    if (wordsUsed > ObFirstCaptureTemplate_SPEC.wordBudget) {
      trimmed = true;
      break;
    }
    sections.push({ heading: section.heading, lines });
  }
  return { title: ObFirstCaptureTemplate_SPEC.name, sections, wordsUsed, trimmed };
}

/** Missing required sections for a context. */
export function obFirstCaptureMissing(context: Readonly<Record<string, string>>): readonly string[] {
  return ObFirstCaptureTemplate_SPEC.sections
    .filter((section) => section.required && (context[section.heading] ?? '').trim().length === 0)
    .map((section) => section.heading);
}

/** Fires for a situation tag? */
export function obFirstCaptureFires(situationTags: readonly string[]): boolean {
  return situationTags.some((tag) => ObFirstCaptureTemplate_SPEC.triggers.includes(tag));
}

export const obFirstCaptureMeta = { key: 'ob-first-capture', family: 'onboarding-flows-x', module: 'First Capture Flow (Onboarding)', version: 6 };
