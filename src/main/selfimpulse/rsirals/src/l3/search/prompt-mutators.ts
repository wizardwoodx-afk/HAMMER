// Prompt-template mutator library (MASS workflow search): deterministic,
// LLM-free template transformations used by mutation/crossover operators.
// Each mutator declares a name + applicability check so search can report
// which operator produced a winning template.

import { seededRandom } from '../base.js';
import type { PromptTemplate } from '../types.js';

export interface TemplateMutator {
  readonly name: string;
  /** True when this mutator can apply to the template. */
  applies(template: PromptTemplate): boolean;
  /** Deterministic mutation under seed. */
  mutate(template: PromptTemplate, seed: number): PromptTemplate;
}

const STYLE_HINTS = [
  'Work through the problem step by step before answering.',
  'State your key assumptions explicitly.',
  'If information is missing, state what you would need.',
  'Prefer concrete, verifiable statements over vague claims.',
  'Summarize your conclusion in one final line.',
  'Check your answer once more for consistency before finalizing.',
] as const;

const FORMAT_HINTS = [
  'Number each distinct step.',
  'Use short paragraphs; avoid walls of text.',
  'Begin with a one-sentence plan.',
  'End with: ANSWER: <final answer>',
] as const;

const PRUNED_PREFIXES = [
  'Think carefully.',
  'Take your time.',
  'Please do your best.',
  'As an AI,',
] as const;

export const styleHintMutator: TemplateMutator = {
  name: 'style-hint',
  applies: () => true,
  mutate: (template, seed) => {
    const rng = seededRandom(seed);
    const hint = STYLE_HINTS[Math.floor(rng() * STYLE_HINTS.length)]!;
    return { ...template, template: `${hint}\n${template.template}`, source: 'mutation' };
  },
};

export const formatHintMutator: TemplateMutator = {
  name: 'format-hint',
  applies: () => true,
  mutate: (template, seed) => {
    const rng = seededRandom(seed);
    const hint = FORMAT_HINTS[Math.floor(rng() * FORMAT_HINTS.length)]!;
    return { ...template, template: `${template.template}\n${hint}`, source: 'mutation' };
  },
};

export const prunePrefixMutator: TemplateMutator = {
  name: 'prune-prefix',
  applies: (t) => PRUNED_PREFIXES.some((p) => t.template.startsWith(p)),
  mutate: (template) => {
    let text = template.template;
    for (const p of PRUNED_PREFIXES) {
      if (text.startsWith(p)) {
        text = text.slice(p.length).replace(/^\s*\n?/, '');
      }
    }
    return { ...template, template: text.length > 0 ? text : template.template, source: 'mutation' };
  },
};

/** Swap slot emphasis: moves {history} after {scratchpad} (or back). */
export const slotOrderMutator: TemplateMutator = {
  name: 'slot-order',
  applies: (t) => t.template.includes('{history}') && t.template.includes('{scratchpad}'),
  mutate: (template) => {
    const swapped = template.template
      .replace(/\{history\}([\s\S]*?)\{scratchpad\}/, '{scratchpad}$1{history}');
    return { ...template, template: swapped, source: 'mutation' };
  },
};

/** Tighten output length: appends a max-length instruction. */
export const brevityMutator: TemplateMutator = {
  name: 'brevity',
  applies: (t) => !t.template.toLowerCase().includes('under'),
  mutate: (template) => {
    const rng = seededRandom(seedFrom(template.id));
    const cap = [80, 120, 200][Math.floor(rng() * 3)]!;
    return {
      ...template,
      template: `${template.template}\nKeep the response under ${cap} words.`,
      source: 'mutation',
    };
  },
};

function seedFrom(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export const ALL_TEMPLATE_MUTATORS: readonly TemplateMutator[] = [
  styleHintMutator,
  formatHintMutator,
  prunePrefixMutator,
  slotOrderMutator,
  brevityMutator,
];

/**
 * Apply a random applicable mutator to a random template of the genome's
 * template list. Returns unchanged list if nothing is applicable.
 */
export function mutateTemplateList(
  templates: readonly PromptTemplate[],
  seed: number,
  mutators: readonly TemplateMutator[] = ALL_TEMPLATE_MUTATORS,
): { templates: PromptTemplate[]; mutatorName: string | undefined } {
  const rng = seededRandom(seed);
  const candidates: Array<{ tpl: PromptTemplate; mutator: TemplateMutator }> = [];
  for (const tpl of templates) {
    for (const m of mutators) {
      if (m.applies(tpl)) candidates.push({ tpl, mutator: m });
    }
  }
  if (candidates.length === 0) return { templates: [...templates], mutatorName: undefined };
  const pick = candidates[Math.floor(rng() * candidates.length)]!;
  const nextSeed = Math.floor(rng() * 2 ** 31);
  const mutated = pick.mutator.mutate(pick.tpl, nextSeed);
  return {
    templates: templates.map((t) => (t.id === pick.tpl.id ? mutated : t)),
    mutatorName: pick.mutator.name,
  };
}

/** Crossover: splice the tail of parent B's template onto parent A's head. */
export function crossoverTemplates(a: PromptTemplate, b: PromptTemplate, seed: number): PromptTemplate {
  const rng = seededRandom(seed);
  const aLines = a.template.split('\n');
  const bLines = b.template.split('\n');
  const cut = Math.max(1, Math.floor(rng() * (aLines.length + 1)));
  const head = aLines.slice(0, cut);
  const tail = bLines.slice(Math.floor(rng() * bLines.length));
  const merged = [...head, ...tail].join('\n').trim();
  return {
    id: `${a.id}x${b.id}`,
    role: a.role,
    template: merged.length > 0 ? merged : a.template,
    source: 'crossover',
  };
}
