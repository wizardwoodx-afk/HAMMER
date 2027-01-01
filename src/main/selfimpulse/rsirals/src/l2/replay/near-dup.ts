/**
 * Near-duplicate detection for replay curation: word-shingle Jaccard
 * similarity over trajectory transcripts (cheap, deterministic MinHash
 * alternative suitable for buffer-scale filters). Two trajectories whose
 * Jaccard ≥ threshold are considered duplicates — the later arrival is
 * rejected so the replay buffer stays diverse (off-policy curation).
 */
import type { CurationFilter, ReplayEntry } from '../types.js';

export interface NearDupConfig {
  /** Shingle width in whitespace-separated tokens. */
  readonly shingleSize: number;
  /** Jaccard similarity threshold above which entries are duplicates. */
  readonly threshold: number;
  /** Max tokens considered per transcript (head kept) to bound cost. */
  readonly maxTokens: number;
}

export const DEFAULT_NEAR_DUP_CONFIG: NearDupConfig = {
  shingleSize: 5,
  threshold: 0.8,
  maxTokens: 2000,
};

/** Tokenizes transcript text into bounded lowercase word tokens. */
export function tokenize(text: string, maxTokens: number): string[] {
  return text.toLowerCase().split(/\s+/).filter((t) => t.length > 0).slice(0, maxTokens);
}

/** Builds the shingle set of a transcript. */
export function shingleSet(text: string, config: NearDupConfig): Set<string> {
  const tokens = tokenize(text, config.maxTokens);
  const set = new Set<string>();
  if (tokens.length < config.shingleSize) {
    if (tokens.length > 0) set.add(tokens.join(' '));
    return set;
  }
  for (let i = 0; i <= tokens.length - config.shingleSize; i += 1) {
    set.add(tokens.slice(i, i + config.shingleSize).join(' '));
  }
  return set;
}

/** Jaccard similarity of two sets; 0 when both are empty. */
export function jaccardSimilarity(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) return 0;
  let intersection = 0;
  for (const x of a) if (b.has(x)) intersection += 1;
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/** Transcript of an entry (assistant contents + final answer). */
export function entryTranscript(entry: ReplayEntry): string {
  const parts = entry.trajectory.turns
    .filter((t) => t.role === 'assistant' || t.role === 'tool')
    .map((t) => t.content);
  parts.push(entry.trajectory.finalAnswer);
  return parts.join('\n');
}

/**
 * Stateful near-duplicate filter: keeps the first occurrence of every
 * near-duplicate transcript cluster; later near-duplicates are rejected.
 */
export class NearDuplicateFilter {
  private readonly representatives: Set<string>[] = [];

  constructor(private readonly config: NearDupConfig = DEFAULT_NEAR_DUP_CONFIG) {}

  /** True when the transcript is a near-duplicate of a stored representative. */
  isDuplicate(text: string): boolean {
    const set = shingleSet(text, this.config);
    if (set.size === 0) return false;
    for (const rep of this.representatives) {
      if (jaccardSimilarity(set, rep) >= this.config.threshold) return true;
    }
    return false;
  }

  /** Admits the transcript as a new cluster representative. */
  admit(text: string): void {
    const set = shingleSet(text, this.config);
    if (set.size > 0) this.representatives.push(set);
  }

  /** Combined test-and-admit (the usual curation path). */
  testAndAdmit(text: string): boolean {
    if (this.isDuplicate(text)) return false;
    this.admit(text);
    return true;
  }

  /** Number of cluster representatives stored. */
  clusterCount(): number {
    return this.representatives.length;
  }

  reset(): void {
    this.representatives.length = 0;
  }

  /** Compile into a stateful CurationFilter (replay pipeline integration). */
  toFilter(id = 'near-duplicate'): CurationFilter {
    return {
      id,
      description: `rejects trajectories with shingle-Jaccard ≥ ${this.config.threshold} against stored representatives`,
      predicate: (entry: ReplayEntry): boolean => this.testAndAdmit(entryTranscript(entry)),
    };
  }
}
