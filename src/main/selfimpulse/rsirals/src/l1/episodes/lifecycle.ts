/**
 * Episode compaction + summarization. Old episodes are converted to compact
 * summaries via the ModelClient port (Reflexion-style distillation of
 * transcripts) so long-running systems keep bounded storage while preserving
 * the lessons needed by retrieval.
 */
import type { ModelClient } from '../ports.js';
import { EpisodeCompactionFailedError } from '../errors.js';
import { nowIso, l1Id, truncate } from '../utils.js';
import type { EpisodeRecord } from '../schemas/episode.js';
import type { EpisodeStore } from './store.js';

/** Policy deciding which episodes are eligible for compaction. */
export interface CompactionPolicy {
  /** Compact episodes older than this many finished episodes (rank by recency). */
  maxLiveEpisodes?: number;
  /** Compact episodes whose endedAt is older than this ISO timestamp. */
  olderThan?: string;
  /** Never compact episodes with reward >= this threshold (preserve exemplars). */
  preserveRewardAbove?: number;
  /** Never compact episodes tagged with these tags. */
  preserveTags?: string[];
  /** Target count of live episodes after compaction. */
  targetLiveEpisodes?: number;
}

export const DEFAULT_COMPACTION_POLICY: Required<CompactionPolicy> = {
  maxLiveEpisodes: 500,
  olderThan: '',
  preserveRewardAbove: 0.9,
  preserveTags: ['exemplar', 'pinned'],
  targetLiveEpisodes: 250,
};

/** A compacted episode: original metadata + LLM summary + reduced transcript. */
export interface CompactionResult {
  episodeId: string;
  summary: string;
  /** Steps kept (success path head + failures) when reduction is partial. */
  retainedSteps: number;
  originalSteps: number;
  compactedAt: string;
  modelUsed: boolean;
}

/**
 * EpisodeCompactor: selects episodes by policy, asks the ModelClient for a
 * Reflexion-style summary, writes back `summary` + `lifecycle: 'summarized'`,
 * and can rewrite the store dropping verbose step payloads from summarized
 * episodes (the record stays retrievable with its summary).
 */
export class EpisodeCompactor {
  private readonly policy: Required<CompactionPolicy>;

  constructor(
    private readonly store: EpisodeStore,
    private readonly model: ModelClient | null,
    policy: CompactionPolicy = {},
  ) {
    this.policy = { ...DEFAULT_COMPACTION_POLICY, ...policy };
  }

  /** Select episode ids eligible for compaction under the current policy. */
  async select(signal?: AbortSignal): Promise<EpisodeRecord[]> {
    const all = await this.store.list({ sortBy: 'recency' }, signal);
    const live = all.filter((e) => e.lifecycle === 'live');
    const eligible: EpisodeRecord[] = [];
    for (const e of live) {
      if (this.isPreserved(e)) continue;
      if (this.policy.olderThan && e.endedAt && e.endedAt >= this.policy.olderThan) continue;
      eligible.push(e);
    }
    // Enforce target: if still above target live count, extend by recency rank.
    const overflow = live.length - this.policy.targetLiveEpisodes;
    if (overflow > 0) {
      const oldest = live
        .filter((e) => !this.isPreserved(e) && !eligible.some((x) => x.id === e.id))
        .slice(overflow > eligible.length ? 0 : eligible.length)
        .slice(0, Math.max(0, overflow));
      for (const e of oldest) if (!eligible.some((x) => x.id === e.id)) eligible.push(e);
    }
    return eligible;
  }

  private isPreserved(e: EpisodeRecord): boolean {
    if (e.reward !== undefined && e.reward > this.policy.preserveRewardAbove) return true;
    if (this.policy.preserveTags.some((t) => e.tags.includes(t))) return true;
    return false;
  }

  /**
   * Compact one episode: produce a summary (model when available, heuristic
   * fallback otherwise), mark it summarized, persist.
   */
  async compactOne(episode: EpisodeRecord, signal?: AbortSignal): Promise<CompactionResult> {
    const summary = await this.summarize(episode, signal);
    const retained = retainCriticalSteps(episode);
    const updated: EpisodeRecord = {
      ...episode,
      summary,
      lifecycle: 'summarized',
      endedAt: episode.endedAt ?? nowIso(),
      // Summarized episodes keep only critical steps in the hot record.
      steps: retained,
    };
    await this.store.update(updated, signal);
    return {
      episodeId: episode.id,
      summary,
      retainedSteps: retained.length,
      originalSteps: episode.steps.length,
      compactedAt: nowIso(),
      modelUsed: this.model !== null,
    };
  }

  /** Compact all policy-eligible episodes. Bounded by AbortSignal + maxBatch. */
  async run(signal?: AbortSignal, maxBatch = 64): Promise<CompactionResult[]> {
    const eligible = await this.select(signal);
    const batch = eligible.slice(0, maxBatch);
    const results: CompactionResult[] = [];
    for (const e of batch) {
      signal?.throwIfAborted();
      try {
        results.push(await this.compactOne(e, signal));
      } catch (err) {
        if (signal?.aborted) throw err;
        throw new EpisodeCompactionFailedError(`failed to compact ${e.id}`, {
          cause: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return results;
  }

  /**
   * Summary generation. Model prompt asks for a Reflexion-style structured
   * summary (task, approach, key decisions, outcome, lesson). Falls back to a
   * deterministic heuristic summary when no model is wired or the call fails.
   */
  private async summarize(episode: EpisodeRecord, signal?: AbortSignal): Promise<string> {
    if (this.model) {
      try {
        const res = await this.model.complete(
          {
            system:
              'You compress agent episode transcripts into compact structured summaries. ' +
              'Output plain text with sections: TASK, APPROACH, KEY DECISIONS, OUTCOME, LESSON. ' +
              'Be terse; each section at most 2 sentences.',
            messages: [
              {
                role: 'user',
                content:
                  `EPISODE transcript to compress.\n` +
                  `Task type: ${episode.taskType}\nOutcome: ${episode.outcome}\n` +
                  `Reward: ${episode.reward ?? 'n/a'}\nTranscript:\n${renderTranscript(episode, 6000)}`,
              },
            ],
            maxTokens: 600,
          },
          signal,
        );
        if (res.ok && res.value.text.trim().length > 0) {
          return res.value.text.trim();
        }
      } catch (err) {
        if (signal?.aborted) throw err;
        // fall through to heuristic summary
      }
    }
    return heuristicSummary(episode);
  }
}

/** Keep answer steps, error steps, and (for long transcripts) leading steps. */
export function retainCriticalSteps(episode: EpisodeRecord) {
  const critical = episode.steps.filter(
    (s) => s.kind === 'answer' || s.verdict === 'error',
  );
  // Short transcripts are already critical-only (head ⊆ critical); keep an
  // explicit head only for longer transcripts where context is lost otherwise.
  const head = episode.steps.length > 6 ? episode.steps.slice(0, 4) : [];
  const seen = new Set<number>();
  const kept: typeof episode.steps = [];
  for (const s of [...head, ...critical]) {
    if (seen.has(s.index)) continue;
    seen.add(s.index);
    kept.push(s);
  }
  return kept.sort((a, b) => a.index - b.index);
}

/** Deterministic transcript renderer with per-step budget. */
export function renderTranscript(episode: EpisodeRecord, budget = 6000): string {
  const lines: string[] = [];
  for (const s of episode.steps) {
    const kind = s.kind.toUpperCase();
    const tool = s.toolName ? `(${s.toolName}) ` : '';
    const verdict = s.verdict === 'error' ? ' [ERROR]' : '';
    lines.push(`#${s.index} ${kind} ${tool}${truncate(s.content, 400)}${verdict}`);
  }
  return truncate(lines.join('\n'), budget);
}

/** Heuristic fallback summary — must remain informative without a model. */
export function heuristicSummary(episode: EpisodeRecord): string {
  const toolCounts = new Map<string, number>();
  const errors: string[] = [];
  for (const s of episode.steps) {
    if (s.kind === 'tool_call' && s.toolName) {
      toolCounts.set(s.toolName, (toolCounts.get(s.toolName) ?? 0) + 1);
    }
    if (s.verdict === 'error') errors.push(truncate(s.error ?? s.content, 120));
  }
  const tools = [...toolCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([t, n]) => `${t}x${n}`)
    .join(', ');
  const sections = [
    `TASK: ${truncate(episode.taskInput, 160)}`,
    `APPROACH: ${episode.steps.length} steps; tools used: ${tools || 'none'}.`,
    errors.length > 0 ? `ERRORS: ${errors.slice(0, 3).join(' | ')}` : '',
    `OUTCOME: ${episode.outcome} (reward ${episode.reward ?? 'n/a'}, ${Math.round(episode.durationMs / 100) / 10}s)`,
  ].filter(Boolean);
  return sections.join('\n');
}

/** Archive sweeper: physically drop archived records older than cutoff. */
export class EpisodeArchiveSweeper {
  constructor(private readonly store: EpisodeStore) {}

  /** Remove archived episodes older than `cutoffIso`. Returns removed ids. */
  async sweep(cutoffIso: string, signal?: AbortSignal): Promise<string[]> {
    const archived = await this.store.list({ lifecycle: 'archived' }, signal);
    const removed: string[] = [];
    for (const e of archived) {
      signal?.throwIfAborted();
      const stamp = e.endedAt ?? e.startedAt;
      if (stamp < cutoffIso) {
        if (await this.store.delete(e.id, signal)) removed.push(e.id);
      }
    }
    return removed;
  }
}

/** Build a dedup key for episodes to avoid double compaction in racing jobs. */
export function compactionLockKey(episodeId: string): string {
  return `compaction:${episodeId}:${l1Id('lock')}`;
}
