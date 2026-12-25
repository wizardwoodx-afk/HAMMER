// Guidance retrieval (EDGE): pick the most relevant guidance packs for a task
// using shingle-overlap scoring over principles/sketch, with per-task caching.

import type { Task } from '../base.js';
import type { GuidancePack } from '../types.js';
import { wordShingles, jaccard } from '../util.js';

export interface RetrievedGuidance {
  readonly pack: GuidancePack;
  readonly relevance: number;
  readonly matchedOn: readonly string[];
}

export interface GuidanceRetrievalOptions {
  readonly topK?: number; // default 3
  readonly minRelevance?: number; // default 0.05
  readonly shingleSize?: number; // default 3
  readonly domainBoost?: number; // default 0.15 for exact domain match
}

export class GuidanceRetriever {
  private readonly packs: GuidancePack[] = [];
  private readonly options: Required<GuidanceRetrievalOptions>;

  constructor(packs: readonly GuidancePack[] = [], options: GuidanceRetrievalOptions = {}) {
    this.packs = [...packs];
    this.options = {
      topK: options.topK ?? 3,
      minRelevance: options.minRelevance ?? 0.05,
      shingleSize: options.shingleSize ?? 3,
      domainBoost: options.domainBoost ?? 0.15,
    };
  }

  /** (Re)index retrieval over packs. */
  index(packs: readonly GuidancePack[]): void {
    this.packs.length = 0;
    this.packs.push(...packs);
  }

  /** Retrieve top-k relevant packs for a task. */
  retrieve(task: Task, extraContext = ''): RetrievedGuidance[] {
    const queryText = [task.description, extraContext, task.domain ?? ''].join(' ');
    const queryShingles = new Set(wordShingles(queryText, this.options.shingleSize));
    const scored = this.packs.map((pack) => {
      const packText = [...pack.principles, ...pack.pitfalls, pack.exemplarSketch, pack.domain ?? ''].join(' ');
      const packShingles = new Set(wordShingles(packText, this.options.shingleSize));
      const overlap = jaccard(queryShingles, packShingles);
      const domainMatch = task.domain !== undefined && pack.domain === task.domain;
      const relevance = overlap + (domainMatch ? this.options.domainBoost : 0);
      const matchedOn = [...queryShingles].filter((s) => packShingles.has(s)).slice(0, 5);
      return { pack, relevance, matchedOn };
    });
    return scored
      .filter((s) => s.relevance >= this.options.minRelevance)
      .sort((a, b) => b.relevance - a.relevance)
      .slice(0, this.options.topK);
  }

  size(): number {
    return this.packs.length;
  }
}

/** Render retrieved guidance as a single prompt prefix block. */
export function retrievedToPromptPrefix(retrieved: readonly RetrievedGuidance[]): string {
  const lines: string[] = ['Relevant prior experience:'];
  for (const r of retrieved) {
    lines.push(`- (relevance ${r.relevance.toFixed(2)}) ${r.pack.principles.slice(0, 2).join('; ') || r.pack.exemplarSketch}`);
  }
  return lines.join('\n');
}

/** Token cost of injecting retrieved guidance into prompts. */
export function retrievedTokenCost(retrieved: readonly RetrievedGuidance[]): number {
  return retrieved.reduce((acc, r) => acc + r.pack.tokens, 0);
}
