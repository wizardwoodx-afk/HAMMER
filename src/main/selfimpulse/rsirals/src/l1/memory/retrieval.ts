/**
 * Long-term memory retrieval scoring: ranks memory items against a rollout
 * query (lexical relevance × confidence × merge mass × recency) for injection
 * into prompts, with a token budget. Complements the GuidancePackBuilder.
 */
import { tokenize, clamp } from '../utils.js';
import type { MemoryItem, MemoryKind } from '../schemas/memory.js';
import type { LongTermMemoryStore } from './store.js';

export interface MemoryRetrievalOptions {
  /** Per-kind retrieval quotas when mixing kinds. */
  kindQuotas?: Partial<Record<MemoryKind, number>>;
  /** Weight of lexical match vs priors (0..1). */
  lexicalWeight?: number;
  /** Recency half-life in days. */
  recencyHalfLifeDays?: number;
  /** Max items returned. */
  limit?: number;
}

const DEFAULTS: Required<MemoryRetrievalOptions> = {
  kindQuotas: { fact: 3, preference: 2, lesson: 5 },
  lexicalWeight: 0.6,
  recencyHalfLifeDays: 30,
  limit: 10,
};

export interface ScoredMemory {
  item: MemoryItem;
  score: number;
  lexicalScore: number;
}

export class MemoryRetriever {
  private readonly opts: Required<MemoryRetrievalOptions>;

  constructor(private readonly store: LongTermMemoryStore, options: MemoryRetrievalOptions = {}) {
    this.opts = { ...DEFAULTS, ...options };
  }

  /**
   * Rank memories against a query. Score = lexicalWeight * lexicalOverlap
   * + (1 - lexicalWeight) * (confidence prior × merge mass × recency).
   */
  async retrieve(query: string, kinds?: MemoryKind[], signal?: AbortSignal): Promise<ScoredMemory[]> {
    const items = await this.store.list(kinds ? { kinds } : {}, signal);
    const qTokens = new Set(tokenize(query));
    const scored: ScoredMemory[] = items.map((item) => {
      const itemTokens = tokenize(item.content);
      const overlap = jaccardTokens(qTokens, new Set(itemTokens));
      const prior = priorOf(item, this.opts.recencyHalfLifeDays);
      const score = clamp(this.opts.lexicalWeight * overlap + (1 - this.opts.lexicalWeight) * prior, 0, 1);
      return { item, score, lexicalScore: overlap };
    });
    scored.sort((a, b) => b.score - a.score);
    // Enforce per-kind quotas on the ranked list.
    const used: Record<string, number> = {};
    const out: ScoredMemory[] = [];
    for (const s of scored) {
      const quota = this.opts.kindQuotas[s.item.kind] ?? Number.MAX_SAFE_INTEGER;
      used[s.item.kind] = (used[s.item.kind] ?? 0) + 1;
      if (used[s.item.kind] > quota) continue;
      out.push(s);
      if (out.length >= this.opts.limit) break;
    }
    return out;
  }

  /** Render the ranked memories as a prompt block within a token budget. */
  render(scored: ScoredMemory[], tokenBudget = 800): string {
    const lines: string[] = ['## Long-term knowledge'];
    let used = 2;
    for (const { item } of scored) {
      const line = `- (${item.kind}, conf ${item.confidence.toFixed(2)}) ${item.content}`;
      const t = Math.ceil(line.length / 4);
      if (used + t > tokenBudget) break;
      lines.push(line);
      used += t;
    }
    return lines.length > 1 ? lines.join('\n') : '';
  }

  /** Retrieve + render in one call. */
  async retrieveAndRender(query: string, tokenBudget = 800, kinds?: MemoryKind[], signal?: AbortSignal): Promise<string> {
    const scored = await this.retrieve(query, kinds, signal);
    return this.render(scored, tokenBudget);
  }
}

/** Prior term: confidence × log-scaled merge mass × recency decay. */
function priorOf(item: MemoryItem, halfLifeDays: number): number {
  const ageDays = Math.max(0, (Date.now() - Date.parse(item.updatedAt)) / 86_400_000);
  const recency = Math.pow(0.5, ageDays / Math.max(1, halfLifeDays));
  return clamp(item.confidence * Math.sqrt(item.mergeCount) * (0.4 + 0.6 * recency), 0, 1);
}

function jaccardTokens(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}
