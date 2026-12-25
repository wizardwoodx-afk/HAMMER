/**
 * SAGE Generation operation (arXiv:2512.17102): distills new skill candidates
 * from (groups of) episodes via the ModelClient, then proposes them through
 * the SkillCandidateExtractor for validation + dedupe before the Save policy.
 */
import type { ModelClient, EmbeddingProvider } from '../ports.js';
import { ReflectionFailedError } from '../errors.js';
import type { EpisodeRecord } from '../schemas/episode.js';
import { SkillCandidateSchema, type SkillCandidate } from '../schemas/reflection.js';
import { parseModelJson } from '../reflection/prompts.js';
import {
  SKILL_EXTRACTION_SYSTEM,
  buildSkillExtractionPrompt,
} from '../reflection/prompts.js';
import { SkillCandidateExtractor, type SkillProposal } from '../reflection/skill-candidate.js';
import type { SkillEntry } from '../schemas/skill.js';
import type { SkillRegistry } from './registry.js';

export interface GenerationOptions {
  /** Max episodes per generation call. */
  maxEpisodesPerCall?: number;
  temperature?: number;
  maxTokens?: number;
  /** Max candidates accepted per call. */
  maxCandidates?: number;
  /** Skip model calls — derive candidates deterministically (offline mode). */
  offline?: boolean;
}

const DEFAULTS: Required<GenerationOptions> = {
  maxEpisodesPerCall: 8,
  temperature: 0.3,
  maxTokens: 2200,
  maxCandidates: 5,
  offline: false,
};

/** Result of one Generation run. */
export interface GenerationResult {
  proposals: SkillProposal[];
  /** Candidates rejected before dedupe (validation failures). */
  rejected: Array<{ reason: string; name?: string }>;
  tokensUsed: number;
  sourceEpisodes: string[];
}

/**
 * SkillGenerator — SAGE Generation op. Inputs are successful (and
 * instructive-failure) episodes; output is deduplicated skill proposals.
 */
export class SkillGenerator {
  private readonly opts: Required<GenerationOptions>;
  private readonly extractor: SkillCandidateExtractor;

  constructor(
    private readonly model: ModelClient | null,
    private readonly registry: SkillRegistry,
    options: GenerationOptions = {},
    embeddings?: EmbeddingProvider,
    dedupeOptions?: ConstructorParameters<typeof SkillCandidateExtractor>[1],
  ) {
    this.opts = { ...DEFAULTS, ...options };
    this.extractor = new SkillCandidateExtractor(embeddings, dedupeOptions);
  }

  /**
   * Generate skill candidates from a set of episodes (typically successes of
   * one task type, mixed with failures when `includeFailures`).
   */
  async generateFromEpisodes(
    taskType: string,
    episodes: EpisodeRecord[],
    signal?: AbortSignal,
  ): Promise<GenerationResult> {
    const selected = episodes.slice(0, this.opts.maxEpisodesPerCall);
    const rejected: GenerationResult['rejected'] = [];
    let tokensUsed = 0;
    let candidates: SkillCandidate[] = [];

    if (this.opts.offline || !this.model) {
      candidates = offlineCandidates(taskType, selected);
    } else {
      const res = await this.model.complete(
        {
          system: SKILL_EXTRACTION_SYSTEM,
          messages: [{ role: 'user', content: buildSkillExtractionPrompt(taskType, selected) }],
          temperature: this.opts.temperature,
          maxTokens: this.opts.maxTokens,
        },
        signal,
      );
      if (!res.ok) {
        throw new ReflectionFailedError(`skill generation model error: ${String(res.error)}`);
      }
      tokensUsed = (res.value.tokensIn ?? 0) + (res.value.tokensOut ?? 0);
      const parsed = parseModelJson<{ candidates?: unknown }>(res.value.text);
      if (!parsed.ok) {
        throw new ReflectionFailedError(`skill generation JSON error: ${parsed.error}`);
      }
      const raw = Array.isArray((parsed.value as { candidates?: unknown }).candidates)
        ? ((parsed.value as { candidates: unknown[] }).candidates as Array<Record<string, unknown>>)
        : [];
      for (const [i, r] of raw.entries()) {
        const v = SkillCandidateSchema.safeParse({
          ...r,
          taskType: typeof r.taskType === 'string' ? r.taskType : taskType,
        });
        if (v.success) candidates.push(v.data);
        else {
          rejected.push({
            reason: v.error.issues.map((iss) => `${iss.path.join('.')}: ${iss.message}`).join('; '),
            name: typeof r.name === 'string' ? r.name : `candidate-${i}`,
          });
        }
      }
      candidates = candidates.slice(0, this.opts.maxCandidates);
    }

    if (selected.length === 0) {
      return { proposals: [], rejected, tokensUsed, sourceEpisodes: [] };
    }
    const existing = await this.registry.list(signal);
    const anchorEpisode = { ...selected[0], taskType } as EpisodeRecord;
    const proposals: SkillProposal[] = [];
    for (const candidate of candidates) {
      const props = await this.extractor.extract([candidate], anchorEpisode, existing, signal);
      proposals.push(...props);
    }
    return {
      proposals,
      rejected,
      tokensUsed,
      sourceEpisodes: selected.map((e) => e.id),
    };
  }

  /**
   * Persist accepted proposals into the registry as draft skills (Save policy
   * promotes them to active). Returns created entries + save rejections.
   */
  async persistProposals(
    proposals: SkillProposal[],
    signal?: AbortSignal,
  ): Promise<{ created: SkillEntry[]; rejected: Array<{ name: string; reason: string }> }> {
    const created: SkillEntry[] = [];
    const rejected: Array<{ name: string; reason: string }> = [];
    for (const p of proposals) {
      signal?.throwIfAborted();
      if (p.dedupe === 'duplicate_dropped' && p.matchedSkillId) {
        rejected.push({ name: p.candidate.name, reason: `duplicate of ${p.matchedSkillId}` });
        continue;
      }
      try {
        const entry = await this.registry.createFromCandidate(p.candidate, p.sourceEpisodes, signal);
        created.push(entry);
      } catch (err) {
        if (signal?.aborted) throw err;
        rejected.push({
          name: p.candidate.name,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return { created, rejected };
  }

  /** Session dedupe reset (call between epochs). */
  resetSession(): void {
    this.extractor.resetSession();
  }
}

/**
 * Offline deterministic candidate derivation (no model): generalizes the tool
 * sequences of successful episodes into one candidate per distinct sequence.
 */
export function offlineCandidates(taskType: string, episodes: EpisodeRecord[]): SkillCandidate[] {
  const out: SkillCandidate[] = [];
  const seenSequences = new Set<string>();
  for (const e of episodes) {
    if (e.outcome !== 'success') continue;
    const tools = e.steps
      .filter((s) => s.kind === 'tool_call' && s.toolName)
      .map((s) => s.toolName!);
    if (tools.length < 2) continue;
    const seq = tools.join('->');
    if (seenSequences.has(seq)) continue;
    seenSequences.add(seq);
    const v = SkillCandidateSchema.safeParse({
      name: `pipeline-${tools.join('-').slice(0, 40)}`,
      description: `Tool pipeline ${seq} observed to succeed on task type ${taskType}.`,
      trigger: `Task of type ${taskType} requiring the steps implied by ${seq}`,
      procedure: `1. ${tools.map((t, i) => `Call ${t}${i === 0 ? '' : ' with inputs derived from the previous output'}`).join('.\n2. ')}.`,
      confidence: 0.4,
      origin: 'success',
      evidenceSteps: e.steps.filter((s) => s.kind === 'tool_call').map((s) => s.index),
      tags: tools.slice(0, 6),
      taskType,
    });
    if (v.success) out.push(v.data);
  }
  return out.slice(0, DEFAULTS.maxCandidates);
}
