/**
 * GuidancePackBuilder — EDGE-style retrieval-to-guidance converter: given a
 * rollout query (task description), assembles a compact "guidance pack" from
 * (1) retrieved skills (hybrid retriever + MMR diversification), (2) sampled
 * replayed experiences, and (3) relevant long-term memories. The rendered
 * pack is injected into future rollouts as a prompt prefix by the agent.
 */
import { nowIso, l1Id, truncate } from '../utils.js';
import { clamp } from '../utils.js';
import type { GuidancePack } from '../schemas/memory.js';
import type { SkillQueryInput } from '../schemas/skill.js';
import type { SkillRetriever } from '../skill-library/retrieval.js';
import { diversify } from '../skill-library/retrieval.js';
import type { SkillRegistry } from '../skill-library/registry.js';
import { edgeGuidanceWeight } from '../skill-library/edge.js';
import type { ExperienceReplayBuffer } from './replay.js';
import type { LongTermMemory } from './longterm.js';

export interface GuidancePackOptions {
  /** Max skills per pack. */
  maxSkills?: number;
  /** Max replayed experiences per pack. */
  maxExperiences?: number;
  /** Max long-term memories per pack. */
  maxMemories?: number;
  /** Token budget for the whole rendered pack. */
  tokenBudget?: number;
  /** MMR lambda for skill diversification (1 = relevance only). */
  diversityLambda?: number;
  /** Include failures in guidance (instructive) or only successes. */
  includeFailures?: boolean;
}

const DEFAULTS: Required<GuidancePackOptions> = {
  maxSkills: 3,
  maxExperiences: 4,
  maxMemories: 5,
  tokenBudget: 3000,
  diversityLambda: 0.7,
  includeFailures: true,
};

export class GuidancePackBuilder {
  private readonly opts: Required<GuidancePackOptions>;

  constructor(
    private readonly retriever: SkillRetriever,
    private readonly registry: SkillRegistry,
    private readonly replay: ExperienceReplayBuffer | null,
    private readonly ltm: LongTermMemory | null,
    options: GuidancePackOptions = {},
  ) {
    this.opts = { ...DEFAULTS, ...options };
  }

  /**
   * Build a guidance pack for a query. Never throws on empty subsystems:
   * missing skills/experiences/memories simply produce smaller packs.
   */
  async build(
    query: string,
    taskType?: string,
    signal?: AbortSignal,
  ): Promise<GuidancePack> {
    // 1. Skills: hybrid retrieval + MMR diversification.
    const skillQuery: SkillQueryInput = {
      text: query,
      taskType,
      limit: this.opts.maxSkills * 3,
      includeDeprecated: false,
      includeMeta: false,
      minSuccessRate: 0,
      semanticWeight: 0.7,
    };
    const matches = await this.retriever.retrieve(skillQuery, signal);
    const enriched: Array<{ match: (typeof matches)[number]; entry: Awaited<ReturnType<SkillRegistry['find']>> }> = [];
    for (const m of matches) {
      const entry = await this.registry.find(m.skillId, signal);
      if (entry) enriched.push({ match: m, entry });
    }
    const diversified = diversify(
      enriched.filter((e): e is { match: (typeof matches)[number]; entry: NonNullable<(typeof enriched)[number]['entry']> } => e.entry !== null),
      this.opts.diversityLambda,
      this.opts.maxSkills,
    );
    const skills = diversified.map(({ match, entry }) => {
      const body = entry.versions[entry.versions.length - 1]?.body ?? '';
      // EDGE guidance weighting: downweighted skills contribute a fraction.
      const frac = edgeGuidanceWeight(entry.usage.meanRolloutGain, 0);
      const excerptLen = Math.max(200, Math.floor(1000 * frac));
      return {
        skillId: entry.id,
        name: entry.metadata.name,
        trigger: entry.metadata.trigger,
        bodyExcerpt: truncate(body, excerptLen),
        score: match.score,
      };
    });

    // 2. Experiences: prioritized replay sampling, relevance-filtered.
    const experiences: GuidancePack['experiences'] = [];
    if (this.replay) {
      const sampled = await this.replay.sample(this.opts.maxExperiences, taskType, signal);
      const ql = query.toLowerCase();
      for (const e of sampled) {
        if (!this.opts.includeFailures && e.outcome === 'failure') continue;
        if (!experienceRelevant(e.transcriptHead, e.lessons, ql)) continue;
        experiences.push({
          episodeId: e.episodeId,
          outcome: e.outcome,
          summary: truncate(e.transcriptHead, 800),
          lessons: e.lessons,
          priority: e.priority,
        });
      }
    }

    // 3. Memories: relevance-filtered long-term memory.
    const memories: GuidancePack['memories'] = [];
    if (this.ltm) {
      const items = await this.ltm.query(
        { taskType, limit: this.opts.maxMemories * 2, minConfidence: 0.3 },
        signal,
      );
      const ql = query.toLowerCase();
      const scored = items
        .map((m) => ({
          m,
          s: m.content
            .toLowerCase()
            .split(/\W+/)
            .filter((t) => t.length > 2 && ql.includes(t)).length,
        }))
        .sort((a, b) => b.s - a.s)
        .filter((x) => x.s > 0)
        .slice(0, this.opts.maxMemories);
      for (const { m } of scored) {
        memories.push({ id: m.id, kind: m.kind, content: truncate(m.content, 600) });
        void this.ltm.recordRecall(m.id, signal).catch(() => undefined);
      }
    }

    const pack: GuidancePack = {
      id: l1Id('gp'),
      builtAt: nowIso(),
      query,
      taskType,
      skills,
      experiences,
      memories,
      estimatedTokens: 0,
    };
    pack.estimatedTokens = estimatePackTokens(pack, this.opts.tokenBudget);
    return pack;
  }

  /**
   * Render a pack into a prompt-prefix string within the token budget.
   * Section order: skills (highest value), then memories, then experiences.
   */
  render(pack: GuidancePack, maxTokens = this.opts.tokenBudget): string {
    const sections: string[] = [];
    let used = 0;
    const perSection = Math.floor(maxTokens / 3);

    if (pack.skills.length > 0) {
      const lines: string[] = ['## Applicable skills'];
      for (const s of pack.skills) {
        lines.push(`### ${s.name} (match ${(s.score * 100).toFixed(0)}%)`);
        lines.push(`When: ${truncate(s.trigger, 200)}`);
        lines.push(truncate(s.bodyExcerpt, perSection * 4));
      }
      const text = lines.join('\n');
      if (used + tokensOf(text) <= maxTokens) {
        sections.push(text);
        used += tokensOf(text);
      }
    }

    if (pack.memories.length > 0) {
      const lines: string[] = ['## Relevant knowledge'];
      for (const m of pack.memories) {
        lines.push(`- (${m.kind}) ${m.content}`);
      }
      const text = lines.join('\n');
      if (used + tokensOf(text) <= maxTokens) {
        sections.push(text);
        used += tokensOf(text);
      }
    }

    if (pack.experiences.length > 0) {
      const lines: string[] = ['## Relevant past experience'];
      for (const e of pack.experiences) {
        lines.push(`- [${e.outcome}] ${e.summary}`);
        for (const l of e.lessons.slice(0, 3)) lines.push(`  * lesson: ${l}`);
      }
      const text = lines.join('\n');
      if (used + tokensOf(text) <= maxTokens) {
        sections.push(text);
        used += tokensOf(text);
      }
    }

    return sections.join('\n\n');
  }

  /** Build + render in one call (agent-side convenience). */
  async buildAndRender(query: string, taskType?: string, signal?: AbortSignal): Promise<{ pack: GuidancePack; promptPrefix: string }> {
    const pack = await this.build(query, taskType, signal);
    return { pack, promptPrefix: this.render(pack) };
  }
}

/** Crude token estimate for pack rendering (4 chars/token). */
export function tokensOf(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

/** Clamp the stored estimatedTokens to the budget (informational). */
function estimatePackTokens(pack: GuidancePack, budget: number): number {
  const raw =
    pack.skills.reduce((s, x) => s + tokensOf(x.bodyExcerpt) + tokensOf(x.trigger), 0) +
    pack.memories.reduce((s, x) => s + tokensOf(x.content), 0) +
    pack.experiences.reduce((s, x) => s + tokensOf(x.summary) + x.lessons.reduce((a, l) => a + tokensOf(l), 0), 0);
  return Math.min(Math.max(1, raw), budget * 4);
}

/** Empty-pack guard: whether a pack carries any usable guidance. */
export function isUsablePack(pack: GuidancePack): boolean {
  return pack.skills.length > 0 || pack.experiences.length > 0 || pack.memories.length > 0;
}

/** Relevance gate for replayed experiences: any query-token overlap in the
 * transcript head or attached lessons (tokens longer than 2 chars). */
function experienceRelevant(transcriptHead: string, lessons: string[], qlower: string): boolean {
  const haystack = `${transcriptHead} ${lessons.join(' ')}`.toLowerCase();
  const tokens = qlower.split(/[^a-z0-9]+/).filter((t) => t.length > 2);
  if (tokens.length === 0) return true; // degenerate query: keep everything
  return tokens.some((t) => haystack.includes(t));
}

/** Utility: clamp pack priority weights into [0,1] for downstream scoring. */
export function normalizePackScores(pack: GuidancePack): GuidancePack {
  const maxScore = pack.skills.reduce((m, s) => Math.max(m, s.score), 0);
  if (maxScore <= 0) return pack;
  return {
    ...pack,
    skills: pack.skills.map((s) => ({ ...s, score: clamp(s.score / maxScore, 0, 1) })),
  };
}
