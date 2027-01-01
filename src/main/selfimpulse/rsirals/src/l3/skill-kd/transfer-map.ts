// SKILL-KD transfer map: build a domain → skills index so the agent layer
// can inject relevant distilled skills into future rollouts (conditions the
// L2 policy per task domain; supports scoring by task-text similarity).

import type { SkillCandidate } from '../types.js';
import { wordShingles, jaccard } from '../util.js';

export interface TransferEntry {
  readonly domain: string;
  readonly skills: readonly SkillCandidate[];
}

export interface TransferMap {
  readonly entries: readonly TransferEntry[];
  /** Retrieve skills for a task description, ranked by relevance. */
  forTask(taskDescription: string, limit?: number): readonly { skill: SkillCandidate; relevance: number }[];
  /** Retrieve skills by explicit domain label. */
  forDomain(domain: string): readonly SkillCandidate[];
  domains(): readonly string[];
}

export interface TransferMapOptions {
  readonly defaultDomain: string;
  readonly minRelevance: number; // drop skills below this lexical relevance
}

const DEFAULTS: TransferMapOptions = {
  defaultDomain: 'general',
  minRelevance: 0.05,
};

/** Build the transfer map from clustered skills. */
export function buildTransferMap(
  skills: readonly SkillCandidate[],
  options: Partial<TransferMapOptions> = {},
): TransferMap {
  const cfg = { ...DEFAULTS, ...options };
  const byDomain = new Map<string, SkillCandidate[]>();
  for (const s of skills) {
    const d = s.domain ?? cfg.defaultDomain;
    const list = byDomain.get(d) ?? [];
    list.push(s);
    byDomain.set(d, list);
  }
  const entries: TransferEntry[] = [...byDomain.entries()]
    .map(([domain, list]) => ({ domain, skills: list.sort(byImpact) }));

  const taskShingles = (text: string, n: number) => new Set(wordShingles(text, n));

  return {
    entries,
    forTask(taskDescription: string, limit = 3) {
      const tUni = taskShingles(taskDescription, 1);
      const tBi = taskShingles(taskDescription, 2);
      const scored: Array<{ skill: SkillCandidate; relevance: number }> = [];
      for (const s of skills) {
        const text = `${s.instruction} ${s.evidence.positiveExample}`;
        const sUni = taskShingles(text, 1);
        const sBi = taskShingles(text, 2);
        // blend unigram and bigram overlap: unigrams tolerate inflection, bigrams precision
        const rel = 0.5 * jaccard(tUni, sUni) + 0.5 * jaccard(tBi, sBi);
        if (rel >= cfg.minRelevance) scored.push({ skill: s, relevance: rel });
      }
      return scored.sort((a, b) => b.relevance - a.relevance || byImpact(b.skill, a.skill)).slice(0, limit);
    },
    forDomain(domain: string) {
      return byDomain.get(domain) ?? [];
    },
    domains() {
      return [...byDomain.keys()].sort();
    },
  };
}

function byImpact(a: SkillCandidate, b: SkillCandidate): number {
  return b.clusterSize * b.evidence.meanQuality - a.clusterSize * a.evidence.meanQuality;
}

/** Render skills as an injection-ready system-prompt fragment. */
export function renderSkillInjection(
  skills: readonly { skill: SkillCandidate; relevance: number }[],
  maxChars = 2000,
): string {
  if (skills.length === 0) return '';
  const lines: string[] = ['Relevant distilled skills (follow when applicable):'];
  let used = lines[0]!.length;
  for (const { skill } of skills) {
    const line = `- ${skill.instruction}`;
    if (used + line.length > maxChars) break;
    lines.push(line);
    used += line.length;
  }
  return lines.join('\n');
}

/** Coverage report: how many domains have at least one skill. */
export function coverageStats(map: TransferMap): { domains: number; skills: number; emptyDomains: number } {
  return {
    domains: map.entries.length,
    skills: map.entries.reduce((s, e) => s + e.skills.length, 0),
    emptyDomains: map.entries.filter((e) => e.skills.length === 0).length,
  };
}
