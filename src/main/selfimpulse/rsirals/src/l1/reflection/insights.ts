/**
 * Cross-episode insight mining: frequent error n-grams, tool co-occurrence,
 * failure/success sequence patterns. Feeds the failure analyzer and the
 * meta-reflection pass with data-driven signals (no model required).
 */
import { tokenize, nowIso } from '../utils.js';
import type { EpisodeRecord } from '../schemas/episode.js';
import type { EpisodeStore } from '../episodes/store.js';

export interface ErrorNgramInsight {
  ngram: string;
  count: number;
  episodes: string[];
  /** Normalized frequency among analyzed failures. */
  frequency: number;
}

export interface ToolSequenceInsight {
  sequence: string;
  count: number;
  successCount: number;
  failureCount: number;
  /** Success rate of episodes containing this exact tool sequence. */
  successRate: number;
}

export interface InsightReport {
  generatedAt: string;
  episodesAnalyzed: number;
  failuresAnalyzed: number;
  errorNgrams: ErrorNgramInsight[];
  toolSequences: ToolSequenceInsight[];
  /** Tools most predictive of failure (error-rate lift vs overall). */
  riskiestTools: Array<{ tool: string; errorRate: number; lift: number }>;
  /** Lesson suggestions derived purely from statistics. */
  suggestions: string[];
}

export interface InsightOptions {
  /** Max n-gram length (in words) mined from error texts. */
  maxNgram?: number;
  /** Minimum occurrences for an n-gram/sequence to be reported. */
  minCount?: number;
  /** Max insights per category. */
  maxInsights?: number;
}

const DEFAULTS: Required<InsightOptions> = {
  maxNgram: 4,
  minCount: 2,
  maxInsights: 10,
};

export class InsightMiner {
  private readonly opts: Required<InsightOptions>;

  constructor(private readonly store: EpisodeStore, options: InsightOptions = {}) {
    this.opts = { ...DEFAULTS, ...options };
  }

  /** Mine one full insight report over the store (bounded by query). */
  async mine(queryLimit = 200, signal?: AbortSignal): Promise<InsightReport> {
    const episodes = await this.store.list({ sortBy: 'recency', limit: queryLimit }, signal);
    const failures = episodes.filter((e) => e.outcome === 'failure');
    const ngrams = this.mineErrorNgrams(failures);
    const sequences = this.mineToolSequences(episodes);
    const riskiest = this.riskiestTools(episodes);
    return {
      generatedAt: nowIso(),
      episodesAnalyzed: episodes.length,
      failuresAnalyzed: failures.length,
      errorNgrams: ngrams,
      toolSequences: sequences,
      riskiestTools: riskiest,
      suggestions: this.suggestions(ngrams, sequences, riskiest),
    };
  }

  /**
   * Error-text n-gram mining: tokenize each error step's text (normalized),
   * count n-grams up to maxNgram, keep those appearing in >= minCount
   * distinct failures.
   */
  mineErrorNgrams(failures: EpisodeRecord[]): ErrorNgramInsight[] {
    const counts = new Map<string, { count: number; episodes: Set<string> }>();
    for (const ep of failures) {
      const texts = ep.steps
        .filter((s) => s.verdict === 'error')
        .map((s) => normalizeForMining(s.error ?? s.content));
      for (const text of texts) {
        const tokens = tokenize(text);
        for (let n = 1; n <= this.opts.maxNgram; n++) {
          for (let i = 0; i + n <= tokens.length; i++) {
            const gram = tokens.slice(i, i + n).join(' ');
            const cur = counts.get(gram) ?? { count: 0, episodes: new Set<string>() };
            cur.count++;
            cur.episodes.add(ep.id);
            counts.set(gram, cur);
          }
        }
      }
    }
    const total = Math.max(1, failures.length);
    return [...counts]
      .filter(([gram, v]) => v.episodes.size >= this.opts.minCount && !shorterSubsumed(gram, counts, v.episodes.size))
      .sort((a, b) => b[1].episodes.size - a[1].episodes.size || b[0].length - a[0].length)
      .slice(0, this.opts.maxInsights)
      .map(([gram, v]) => ({
        ngram: gram,
        count: v.count,
        episodes: [...v.episodes],
        frequency: v.episodes.size / total,
      }));
  }

  /**
   * Tool-sequence mining: exact ordered tool sequences per episode; reports
   * sequences seen in >= minCount episodes with success/failure rates.
   */
  mineToolSequences(episodes: EpisodeRecord[]): ToolSequenceInsight[] {
    const counts = new Map<string, { episodes: Set<string>; success: Set<string>; failure: Set<string> }>();
    for (const ep of episodes) {
      const tools = ep.steps
        .filter((s) => s.kind === 'tool_call' && s.toolName)
        .map((s) => s.toolName!);
      if (tools.length === 0) continue;
      const key = tools.join(' -> ');
      const cur = counts.get(key) ?? { episodes: new Set(), success: new Set(), failure: new Set() };
      cur.episodes.add(ep.id);
      if (ep.outcome === 'success') cur.success.add(ep.id);
      if (ep.outcome === 'failure') cur.failure.add(ep.id);
      counts.set(key, cur);
    }
    return [...counts]
      .filter(([, v]) => v.episodes.size >= this.opts.minCount)
      .sort((a, b) => b[1].episodes.size - a[1].episodes.size)
      .slice(0, this.opts.maxInsights)
      .map(([seq, v]) => ({
        sequence: seq,
        count: v.episodes.size,
        successCount: v.success.size,
        failureCount: v.failure.size,
        successRate: v.episodes.size === 0 ? 0 : v.success.size / v.episodes.size,
      }));
  }

  /** Tools whose per-call error rate lifts above the overall baseline. */
  riskiestTools(episodes: EpisodeRecord[]): InsightReport['riskiestTools'] {
    let totalCalls = 0;
    let totalErrors = 0;
    const perTool = new Map<string, { calls: number; errors: number }>();
    for (const ep of episodes) {
      for (const s of ep.steps) {
        if (s.kind !== 'tool_call' || !s.toolName) continue;
        totalCalls++;
        if (s.verdict === 'error') totalErrors++;
        const cur = perTool.get(s.toolName) ?? { calls: 0, errors: 0 };
        cur.calls++;
        if (s.verdict === 'error') cur.errors++;
        perTool.set(s.toolName, cur);
      }
    }
    const baseline = totalCalls === 0 ? 0 : totalErrors / totalCalls;
    const out: InsightReport['riskiestTools'] = [];
    for (const [tool, s] of perTool) {
      if (s.calls < this.opts.minCount) continue;
      const rate = s.errors / s.calls;
      const lift = baseline === 0 ? (rate > 0 ? 1 : 0) : rate / baseline;
      if (lift > 1.2) out.push({ tool, errorRate: rate, lift });
    }
    return out.sort((a, b) => b.lift - a.lift).slice(0, this.opts.maxInsights);
  }

  /** Deterministic suggestions from the mined signals. */
  private suggestions(
    ngrams: ErrorNgramInsight[],
    sequences: ToolSequenceInsight[],
    riskiest: InsightReport['riskiestTools'],
  ): string[] {
    const out: string[] = [];
    for (const g of ngrams.slice(0, 3)) {
      out.push(`Recurring error pattern "${g.ngram}" appears in ${Math.round(g.frequency * 100)}% of failures — consider a validation skill.`);
    }
    for (const s of sequences) {
      if (s.successRate >= 0.8 && s.count >= 2) {
        out.push(`Tool sequence "${s.sequence}" succeeds ${Math.round(s.successRate * 100)}% of the time — candidate for skill extraction.`);
      } else if (s.successRate <= 0.3 && s.count >= 2) {
        out.push(`Tool sequence "${s.sequence}" succeeds only ${Math.round(s.successRate * 100)}% — investigate or deprecate the pattern.`);
      }
    }
    for (const t of riskiest.slice(0, 3)) {
      out.push(`Tool '${t.tool}' fails at ${Math.round(t.errorRate * 100)}% (${t.lift.toFixed(1)}x baseline) — add pre-call argument validation.`);
    }
    return out;
  }
}

/** Normalize error text for n-gram mining (lowercase, collapse ids/numbers). */
function normalizeForMining(text: string): string {
  return text
    .toLowerCase()
    .replace(/[0-9a-f]{8,}/g, '<id>')
    .replace(/\b\d{2,}\b/g, '<n>')
    .slice(0, 400);
}

/** Drop n-grams fully subsumed by a shorter n-gram with equal support. */
function shorterSubsumed(gram: string, counts: Map<string, { episodes: Set<string> }>, support: number): boolean {
  const words = gram.split(' ');
  if (words.length <= 1) return false;
  const sub = words.slice(0, -1).join(' ');
  const other = counts.get(sub);
  return other !== undefined && other.episodes.size >= support;
}

/** Build a compact insight digest for meta-reflection prompts. */
export function insightDigest(report: InsightReport, maxChars = 1200): string {
  const lines = [
    `Episodes analyzed: ${report.episodesAnalyzed} (${report.failuresAnalyzed} failures)`,
    ...report.errorNgrams.slice(0, 3).map((g) => `error pattern: ${g.ngram} (${Math.round(g.frequency * 100)}%)`),
    ...report.riskiestTools.slice(0, 3).map((t) => `risky tool: ${t.tool} @ ${Math.round(t.errorRate * 100)}%`),
    ...report.suggestions.slice(0, 3),
  ];
  return lines.join('\n').slice(0, maxChars);
}
