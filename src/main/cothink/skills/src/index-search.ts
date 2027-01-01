/**
 * Skill index: inverted keyword index over skill metadata + bodies for
 * selection ranking (progressive loading keeps bodies out of memory until
 * needed, so the index stores term frequencies, not content).
 */

import type { SkillDescriptor } from "@co-think/contracts";

export interface SkillIndexEntry {
  readonly skillId: string;
  readonly terms: ReadonlyMap<string, number>;
  readonly nameTerms: ReadonlySet<string>;
  readonly descriptionTerms: ReadonlySet<string>;
}

const STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "of", "to", "in", "on", "for", "with", "is", "are", "be", "by",
  "as", "at", "from", "that", "this", "it", "its", "use", "using", "when", "you", "your",
]);

export function tokenizeSkillText(text: string, maxTokens = 400): readonly string[] {
  const tokens: string[] = [];
  for (const raw of text.toLowerCase().split(/[^a-z0-9]+/u)) {
    if (raw.length < 3 || raw.length > 40 || STOPWORDS.has(raw)) {
      continue;
    }
    tokens.push(raw);
    if (tokens.length >= maxTokens) {
      break;
    }
  }
  return tokens;
}

/** Small-domain stemming: strip common suffixes so plural/singular match. */
export function stemTerm(term: string): string {
  if (term.length <= 4) {
    return term;
  }
  for (const suffix of ["ing", "ies", "ers", "ed", "es", "s"]) {
    if (term.endsWith(suffix) && term.length - suffix.length >= 3) {
      const stem = term.slice(0, term.length - suffix.length);
      return suffix === "ies" ? `${stem}y` : stem;
    }
  }
  return term;
}

export class SkillIndex {
  private readonly entries = new Map<string, SkillIndexEntry>();

  /** Index a skill from its metadata (body optional for better ranking). */
  index(descriptor: SkillDescriptor, bodyText?: string): void {
    const nameTerms = new Set(tokenizeSkillText(descriptor.name, 20).map(stemTerm));
    const descriptionTerms = new Set(tokenizeSkillText(descriptor.description, 80).map(stemTerm));
    const frequencies = new Map<string, number>();
    const bump = (term: string, weight: number): void => {
      frequencies.set(term, (frequencies.get(term) ?? 0) + weight);
    };
    for (const term of nameTerms) {
      bump(term, 5);
    }
    for (const term of descriptionTerms) {
      bump(term, 3);
    }
    if (bodyText !== undefined) {
      for (const token of tokenizeSkillText(bodyText, 600)) {
        bump(stemTerm(token), 1);
      }
    }
    this.entries.set(descriptor.id, { skillId: descriptor.id, terms: frequencies, nameTerms, descriptionTerms });
  }

  remove(skillId: string): void {
    this.entries.delete(skillId);
  }

  size(): number {
    return this.entries.size;
  }

  /**
   * Rank skills against a goal string. Score: term overlap weighted by
   * name > description > body frequency, normalized by query length.
   */
  rank(goal: string, limit: number, enabledFilter?: (skillId: string) => boolean): readonly { skillId: string; score: number; matched: readonly string[] }[] {
    const queryTerms = [...new Set(tokenizeSkillText(goal, 24).map(stemTerm))];
    if (queryTerms.length === 0) {
      return [];
    }
    const results: { skillId: string; score: number; matched: string[] }[] = [];
    for (const entry of this.entries.values()) {
      if (enabledFilter !== undefined && !enabledFilter(entry.skillId)) {
        continue;
      }
      let score = 0;
      const matched: string[] = [];
      for (const term of queryTerms) {
        const frequency = entry.terms.get(term);
        if (frequency === undefined) {
          continue;
        }
        matched.push(term);
        score += entry.nameTerms.has(term) ? frequency * 2 : entry.descriptionTerms.has(term) ? frequency * 1.5 : frequency * 0.5;
      }
      if (score > 0) {
        results.push({ skillId: entry.skillId, score: score / queryTerms.length, matched });
      }
    }
    return results.sort((a, b) => b.score - a.score || a.skillId.localeCompare(b.skillId)).slice(0, limit);
  }

  /** Coverage report: which query terms no skill matches (for "why nothing"). */
  coverage(goal: string): { matched: readonly string[]; unmatched: readonly string[] } {
    const queryTerms = [...new Set(tokenizeSkillText(goal, 24).map(stemTerm))];
    const matched = new Set<string>();
    for (const entry of this.entries.values()) {
      for (const term of queryTerms) {
        if (entry.terms.has(term)) {
          matched.add(term);
        }
      }
    }
    return {
      matched: queryTerms.filter((term) => matched.has(term)),
      unmatched: queryTerms.filter((term) => !matched.has(term)),
    };
  }

  stats(): { skills: number; totalTerms: number } {
    let totalTerms = 0;
    for (const entry of this.entries.values()) {
      totalTerms += entry.terms.size;
    }
    return { skills: this.entries.size, totalTerms };
  }
}
