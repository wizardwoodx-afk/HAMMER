/**
 * Skill-conditioned prompt injection: renders retrieved skills into a
 * token-budgeted system-prompt section for rollouts. Handles version pinning,
 * trigger framing, per-skill budgets, deduplication of near-identical bodies
 * and truncation markers so downstream reward shaping can attribute behavior
 * to injected skills (SAGE skill-conditioning for L2 rollouts).
 */
import type { SkillEntry } from '../schemas/skill.js';
import { clamp, tokenize } from '../utils.js';

export interface InjectionOptions {
  /** Total token budget for the injected section. */
  tokenBudget?: number;
  /** Header text above the skill section. */
  header?: string;
  /** Per-skill body budget (skills are individually capped first). */
  perSkillTokens?: number;
  /** Maximum number of skills injected. */
  maxSkills?: number;
  /** Whether to include the trigger condition line. */
  includeTrigger?: boolean;
  /** Style of the injected section. */
  style?: 'markdown' | 'numbered';
}

const DEFAULTS: Required<InjectionOptions> = {
  tokenBudget: 1200,
  header: '## Applicable skills (apply when their trigger matches)',
  perSkillTokens: 350,
  maxSkills: 5,
  includeTrigger: true,
  style: 'markdown',
};

export interface InjectedSkill {
  skillId: string;
  name: string;
  version: number;
  /** Tokens consumed by this skill's rendered block. */
  tokens: number;
  /** Whether the body was truncated to fit its budget. */
  truncated: boolean;
}

export interface InjectionResult {
  /** The rendered prompt section (empty string when nothing fits). */
  prompt: string;
  injected: InjectedSkill[];
  /** Skills dropped due to budget or dedupe. */
  skipped: Array<{ skillId: string; reason: string }>;
  totalTokens: number;
}

/** Token estimate consistent with the memory module (~4 chars/token). */
function estTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

/** Word-boundary truncate to a token budget, appending an ellipsis marker. */
function fitBody(body: string, budget: number): { text: string; truncated: boolean } {
  if (estTokens(body) <= budget) return { text: body, truncated: false };
  const words = body.split(/\s+/);
  const out: string[] = [];
  let used = 0;
  for (const w of words) {
    const t = estTokens(`${w} `);
    if (used + t > budget - 1) break;
    out.push(w);
    used += t;
  }
  return { text: `${out.join(' ')} […truncated]`, truncated: true };
}

/**
 * The SkillInjector: converts ranked skill entries into a single prompt
 * section, honoring budgets and dropping near-duplicate bodies (identical
 * first-procedure-line) so the context carries distinct procedures only.
 */
export class SkillInjector {
  private readonly opts: Required<InjectionOptions>;
  constructor(options: InjectionOptions = {}) {
    this.opts = { ...DEFAULTS, ...options };
  }

  /**
   * Render `entries` (assumed pre-ranked best-first) into the prompt section.
   * Deterministic: identical inputs produce identical prompts.
   */
  inject(entries: SkillEntry[], query?: string): InjectionResult {
    const injected: InjectedSkill[] = [];
    const skipped: Array<{ skillId: string; reason: string }> = [];
    const blocks: string[] = [];
    let used = estTokens(this.opts.header) + 1;
    const seenProcedureKeys = new Set<string>();

    for (const entry of entries) {
      if (injected.length >= this.opts.maxSkills) {
        skipped.push({ skillId: entry.id, reason: 'max-skills reached' });
        continue;
      }
      const body = entry.versions[entry.versions.length - 1]?.body ?? '';
      // Dedupe: same opening procedure line = same procedure.
      const procKey = tokenize(body.split('\n').find((l) => l.trim().length > 2) ?? body)
        .slice(0, 10)
        .join(' ');
      if (procKey.length > 0 && seenProcedureKeys.has(procKey)) {
        skipped.push({ skillId: entry.id, reason: 'duplicate procedure of an already-injected skill' });
        continue;
      }
      const fit = fitBody(body, this.opts.perSkillTokens);
      const lines: string[] = [];
      const label = `### ${entry.metadata.name} (v${entry.version})`;
      if (this.opts.includeTrigger) lines.push(`${label} — trigger: ${entry.metadata.trigger}`);
      else lines.push(label);
      lines.push(fit.text);
      const block = lines.join('\n');
      const blockTokens = estTokens(block) + 1;
      if (used + blockTokens > this.opts.tokenBudget) {
        skipped.push({ skillId: entry.id, reason: `token budget exhausted (${used}/${this.opts.tokenBudget})` });
        continue;
      }
      seenProcedureKeys.add(procKey);
      used += blockTokens;
      blocks.push(this.opts.style === 'numbered' ? `${injected.length + 1}. ${block}` : block);
      injected.push({
        skillId: entry.id,
        name: entry.metadata.name,
        version: entry.version,
        tokens: blockTokens,
        truncated: fit.truncated,
      });
    }

    const sections: string[] = [];
    if (query) sections.push(`Context: ${query}`);
    if (blocks.length > 0) {
      sections.push(this.opts.header, this.opts.style === 'numbered' ? '' : '---');
      sections.push(blocks.join('\n\n---\n\n'));
    }
    const prompt = blocks.length === 0 ? '' : sections.filter((s) => s !== '' || this.opts.style === 'numbered').join('\n');
    return { prompt, injected, skipped, totalTokens: used };
  }
}

/**
 * Budget planner for mixed guidance sections (skills + experiences + memories):
 * splits a total budget proportionally by configured weights, reserving a
 * minimum slice for skills when any are available.
 */
export interface SectionBudget {
  skills: number;
  experiences: number;
  memories: number;
}

export function planSectionBudget(
  totalTokens: number,
  weights: { skills?: number; experiences?: number; memories?: number } = {},
  hasSkills = true,
): SectionBudget {
  const w = {
    skills: weights.skills ?? 0.5,
    experiences: weights.experiences ?? 0.3,
    memories: weights.memories ?? 0.2,
  };
  if (!hasSkills) {
    const emSum = clamp(w.experiences + w.memories, 0.0001, 1);
    const experiences = Math.floor((totalTokens * w.experiences) / emSum);
    return { skills: 0, experiences, memories: totalTokens - experiences };
  }
  const sum = clamp(w.skills + w.experiences + w.memories, 0.0001, 1);
  const skills = Math.floor((totalTokens * w.skills) / sum);
  const remaining = totalTokens - skills;
  const emSum = clamp(w.experiences + w.memories, 0.0001, 1);
  const experiences = Math.floor((remaining * w.experiences) / emSum);
  return { skills, experiences, memories: Math.max(0, remaining - experiences) };
}
