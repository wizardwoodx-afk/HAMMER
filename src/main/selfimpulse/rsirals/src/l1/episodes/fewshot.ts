/**
 * Few-shot example selection from the episode store: picks diverse,
 * high-quality success exemplars (plus instructive failures) to embed in
 * agent prompts. Token-budgeted, MMR-diversified, task-type scoped.
 */
import type { EmbeddingProvider } from '../ports.js';
import { cosine, tokenize, truncate, clamp } from '../utils.js';
import type { EpisodeQuery, EpisodeRecord } from '../schemas/episode.js';
import type { EpisodeStore } from './store.js';

export interface FewShotOptions {
  /** Number of examples to select. */
  count?: number;
  /** Token budget for the rendered block. */
  tokenBudget?: number;
  /** Include failed episodes as contrastive (negative) examples. */
  includeFailures?: number;
  /** Minimum reward for success exemplars. */
  minReward?: number;
  /** MMR lambda (1 = pure relevance). */
  diversityLambda?: number;
  /** Max chars per rendered example. */
  maxCharsPerExample?: number;
}

const DEFAULTS: Required<FewShotOptions> = {
  count: 3,
  tokenBudget: 1200,
  includeFailures: 1,
  minReward: 0.8,
  diversityLambda: 0.7,
  maxCharsPerExample: 800,
};

/** One selected few-shot example. */
export interface FewShotExample {
  episodeId: string;
  outcome: 'success' | 'failure' | 'partial';
  /** Compact rendered transcript for the prompt. */
  rendered: string;
  score: number;
}

/** Rendered few-shot block ready for prompt injection. */
export interface FewShotBlock {
  examples: FewShotExample[];
  rendered: string;
  estimatedTokens: number;
}

export class FewShotSelector {
  private readonly opts: Required<FewShotOptions>;

  constructor(
    private readonly store: EpisodeStore,
    private readonly embeddings?: EmbeddingProvider,
    options: FewShotOptions = {},
  ) {
    this.opts = { ...DEFAULTS, ...options };
  }

  /**
   * Select exemplars for a task: top-reward successes (MMR-diversified by
   * input similarity) plus the most instructive recent failure.
   */
  async select(
    query: string,
    taskType?: string,
    signal?: AbortSignal,
  ): Promise<FewShotBlock> {
    const successQuery: EpisodeQuery = {
      outcome: 'success',
      taskType,
      minReward: this.opts.minReward,
      sortBy: 'reward',
      limit: 40,
    };
    const candidates = await this.store.list(successQuery, signal);
    const selected = await this.diversifiedPick(query, candidates, this.opts.count, signal);

    const examples: FewShotExample[] = selected.map((ep) => ({
      episodeId: ep.id,
      outcome: 'success',
      rendered: renderExample(ep, this.opts.maxCharsPerExample),
      score: ep.reward ?? 1,
    }));

    if (this.opts.includeFailures > 0) {
      const failures = await this.store.list(
        { outcome: 'failure', taskType, sortBy: 'recency', limit: this.opts.includeFailures * 5 },
        signal,
      );
      const picked = await this.diversifiedPick(query, failures, this.opts.includeFailures, signal);
      for (const ep of picked) {
        examples.push({
          episodeId: ep.id,
          outcome: 'failure',
          rendered: renderExample(ep, this.opts.maxCharsPerExample),
          score: 0,
        });
      }
    }

    const rendered = renderBlock(examples, this.opts.tokenBudget);
    return { examples, rendered, estimatedTokens: estimateBlockTokens(rendered) };
  }

  /**
   * MMR selection over episodes: relevance = reward for success pool or
   * recency rank for failures, similarity via embeddings when available
   * (fallback: token Jaccard).
   */
  private async diversifiedPick(
    query: string,
    pool: EpisodeRecord[],
    n: number,
    signal?: AbortSignal,
  ): Promise<EpisodeRecord[]> {
    if (pool.length === 0 || n <= 0) return [];
    const relevance = new Map<string, number>();
    for (const ep of pool) {
      relevance.set(ep.id, ep.reward ?? 0.5);
    }
    // semantic relevance boost
    if (this.embeddings) {
      const res = await this.embeddings.embed([query], signal);
      if (res.ok && res.value.length === 1) {
        const qvec = res.value[0];
        const texts = pool.map((ep) => episodeText(ep));
        const vecs = await this.embeddings.embed(texts, signal);
        if (vecs.ok && vecs.value.length === texts.length) {
          for (let i = 0; i < pool.length; i++) {
            relevance.set(pool[i].id, 0.5 * relevance.get(pool[i].id)! + 0.5 * Math.max(0, cosine(qvec, vecs.value[i])));
          }
        }
      }
    }
    const queryTokens = new Set(tokenize(query));
    const selected: EpisodeRecord[] = [];
    const remaining = [...pool];
    while (selected.length < n && remaining.length > 0) {
      let bestIdx = 0;
      let bestScore = -Infinity;
      for (let i = 0; i < remaining.length; i++) {
        const cand = remaining[i];
        let maxSim = 0;
        for (const s of selected) {
          const sim = jaccardEpisode(cand, s, queryTokens);
          if (sim > maxSim) maxSim = sim;
        }
        const mmr = this.opts.diversityLambda * relevance.get(cand.id)! - (1 - this.opts.diversityLambda) * maxSim;
        if (mmr > bestScore) {
          bestScore = mmr;
          bestIdx = i;
        }
      }
      selected.push(remaining[bestIdx]);
      remaining.splice(bestIdx, 1);
    }
    return selected;
  }
}

/** Render one episode as a compact prompt example. */
export function renderExample(ep: EpisodeRecord, maxChars: number): string {
  const lines: string[] = [
    `Task: ${truncate(ep.taskInput, 200)}`,
    `Outcome: ${ep.outcome}${ep.reward !== undefined ? ` (reward ${ep.reward})` : ''}`,
  ];
  const toolCalls = ep.steps.filter((s) => s.kind === 'tool_call');
  if (toolCalls.length > 0) {
    lines.push(`Tools: ${toolCalls.map((s) => s.toolName).join(' -> ')}`);
  }
  const errors = ep.steps.filter((s) => s.verdict === 'error');
  if (errors.length > 0) {
    lines.push(`Errors: ${errors.map((s) => truncate(s.error ?? s.content, 120)).join(' | ')}`);
  }
  if (ep.taskOutput) {
    lines.push(`Answer: ${truncate(ep.taskOutput, 300)}`);
  }
  if (ep.summary) {
    lines.push(`Summary: ${truncate(ep.summary, 300)}`);
  }
  return truncate(lines.join('\n'), maxChars);
}

/** Render the full few-shot block within the token budget. */
export function renderBlock(examples: FewShotExample[], tokenBudget: number): string {
  const parts: string[] = [];
  let used = 0;
  for (const ex of examples) {
    const tag = ex.outcome === 'failure' ? '[FAILURE EXAMPLE — avoid]' : '[SUCCESS EXAMPLE]';
    const text = `${tag}\n${ex.rendered}`;
    const t = estimateBlockTokens(text);
    if (used + t > tokenBudget) break;
    parts.push(text);
    used += t;
  }
  return parts.join('\n\n');
}

export function estimateBlockTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

/** Cheap episode-to-episode similarity (token Jaccard over input + output). */
function jaccardEpisode(a: EpisodeRecord, b: EpisodeRecord, _queryTokens: Set<string>): number {
  const sa = new Set(tokenize(`${a.taskInput} ${a.taskOutput}`));
  const sb = new Set(tokenize(`${b.taskInput} ${b.taskOutput}`));
  if (sa.size === 0 || sb.size === 0) return 0;
  let inter = 0;
  for (const t of sa) if (sb.has(t)) inter++;
  return inter / (sa.size + sb.size - inter);
}

function episodeText(ep: EpisodeRecord): string {
  return `${ep.taskType} ${ep.taskInput} ${ep.taskOutput}`;
}

/** Clamp helper for external scoring integrations. */
export const clampFewShotScore = (v: number): number => clamp(v, 0, 1);
