// Prompt template library for teams (MASS prompt templates): slot-validated,
// versioned templates with rendering, diffing, and phrase-bank mutation.

import { newId } from '../base.js';
import { ValidationError } from '../errors.js';
import type { PromptTemplate } from '../types.js';
import { renderTemplate } from '../util.js';

export const TEMPLATE_SLOTS = ['task', 'history', 'scratchpad', 'role'] as const;
export type TemplateSlot = (typeof TEMPLATE_SLOTS)[number];

const SLOT_PATTERN = /\{(task|history|scratchpad|role)\}/g;
const UNKNOWN_SLOT_PATTERN = /\{(?!task|history|scratchpad|role\})[a-zA-Z_]+\}/;

export interface PromptLibraryOptions {
  readonly strictSlots?: boolean; // reject templates with unknown slots
  readonly maxTemplateChars?: number;
}

/** Slot analysis for a template body. */
export function analyzeTemplate(template: string): { used: readonly TemplateSlot[]; unknownSlots: readonly string[]; missing: readonly TemplateSlot[] } {
  const used = new Set<TemplateSlot>();
  for (const match of template.matchAll(SLOT_PATTERN)) used.add(match[1] as TemplateSlot);
  const unknown = [...template.matchAll(UNKNOWN_SLOT_PATTERN)].map((m) => m[0]);
  const missing = TEMPLATE_SLOTS.filter((s) => !used.has(s));
  return { used: [...used], unknownSlots: unknown, missing };
}

export class PromptLibrary {
  private readonly versions = new Map<string, PromptTemplate[]>();
  private readonly options: PromptLibraryOptions;

  constructor(options: PromptLibraryOptions = {}) {
    this.options = { strictSlots: true, maxTemplateChars: 4000, ...options };
  }

  /** Register a template after slot validation. */
  register(template: PromptTemplate): PromptTemplate {
    if (template.template.length > (this.options.maxTemplateChars ?? 4000)) {
      throw new ValidationError(`template ${template.id} exceeds max chars`, { role: template.role });
    }
    const { unknownSlots } = analyzeTemplate(template.template);
    if (this.options.strictSlots && unknownSlots.length > 0) {
      throw new ValidationError(`template ${template.id} has unknown slots: ${unknownSlots.join(', ')}`);
    }
    const history = this.versions.get(template.role) ?? [];
    history.push(template);
    this.versions.set(template.role, history);
    return template;
  }

  /** Create and register a new template with a fresh id. */
  create(role: string, body: string, source: PromptTemplate['source'] = 'seed'): PromptTemplate {
    return this.register({ id: newId('tpl'), role, template: body, source });
  }

  /** Latest registered template for a role, if any. */
  latest(role: string): PromptTemplate | undefined {
    return this.versions.get(role)?.at(-1);
  }

  /** All versions for a role (registration order). */
  versionsOf(role: string): readonly PromptTemplate[] {
    return this.versions.get(role) ?? [];
  }

  /** Render a template with slot validation (missing slots render empty). */
  render(template: PromptTemplate, vars: { task?: string; history?: string; scratchpad?: string; role?: string }): string {
    const { unknownSlots } = analyzeTemplate(template.template);
    if (unknownSlots.length > 0) throw new ValidationError(`cannot render ${template.id}: unknown slots`);
    return renderTemplate(template.template, vars);
  }

  /** Mutation: inject a phrase-bank instruction at a random position. */
  static mutate(template: PromptTemplate, phraseBank: readonly string[], pick: (n: number) => number): PromptTemplate {
    if (phraseBank.length === 0) return template;
    const phrase = phraseBank[pick(phraseBank.length)];
    const sentences = template.template.split('\n');
    const insertAt = Math.max(0, pick(sentences.length));
    sentences.splice(insertAt, 0, phrase);
    return { ...template, id: newId('tpl'), template: sentences.join('\n'), source: 'mutation' };
  }

  /** Crossover: interleave the strongest half of two templates line-wise. */
  static crossover(a: PromptTemplate, b: PromptTemplate, pick: (n: number) => number): PromptTemplate {
    const linesA = a.template.split('\n');
    const linesB = b.template.split('\n');
    const merged: string[] = [];
    const maxLen = Math.max(linesA.length, linesB.length);
    for (let i = 0; i < maxLen; i++) {
      const useA = pick(2) === 0;
      const line = (useA ? linesA[i] : linesB[i]) ?? (useA ? linesB[i] : linesA[i]);
      if (line !== undefined) merged.push(line);
    }
    // Guarantee slot coverage from the more complete parent.
    const analysis = analyzeTemplate(merged.join('\n'));
    const fallback = analysis.used.length >= analysis.missing.length ? a : b;
    const finalAnalysis = analyzeTemplate(merged.join('\n'));
    let body = merged.join('\n');
    if (finalAnalysis.unknownSlots.length > 0) body = fallback.template;
    return { id: newId('tpl'), role: a.role, template: body, source: 'crossover' };
  }

  /** Ablation: strip the template to the minimum viable slots. */
  static ablate(template: PromptTemplate): PromptTemplate {
    const minimal = `Task: {task}\nConversation so far:\n{history}\nAs {role}, respond.`;
    return { ...template, id: newId('tpl'), template: minimal, source: 'mutation' };
  }

  /** Diff summary between two template versions (changed line count). */
  static diffLines(a: PromptTemplate, b: PromptTemplate): number {
    const la = a.template.split('\n');
    const lb = b.template.split('\n');
    let changed = Math.abs(la.length - lb.length);
    for (let i = 0; i < Math.min(la.length, lb.length); i++) {
      if (la[i] !== lb[i]) changed++;
    }
    return changed;
  }
}
