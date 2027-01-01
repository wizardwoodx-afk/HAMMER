/**
 * PostEpisodeReflector — Reflexion-style (arXiv:2303.11366) post-episode
 * self-critique over the ModelClient port, organized per the reflection
 * taxonomy of arXiv:2607.13104 (trigger -> critique -> lessons/skills).
 * Produces validated ReflectionArtifacts and SkillCandidateBatches.
 */
import type { ModelClient } from '../ports.js';
import { ReflectionFailedError } from '../errors.js';
import { nowIso, l1Id, truncate } from '../utils.js';
import type { EpisodeRecord } from '../schemas/episode.js';
import {
  ReflectionRecordSchema,
  SkillCandidateBatchSchema,
  SkillCandidateSchema,
  type ReflectionArtifact,
  type ReflectionKind,
  type ReflectionTrigger,
  type SkillCandidate,
  type SkillCandidateBatch,
} from '../schemas/reflection.js';
import type { ReflectionStore } from './store.js';
import {
  SELF_CRITIQUE_SYSTEM,
  buildSelfCritiquePrompt,
  parseModelJson,
} from './prompts.js';

export interface ReflectorOptions {
  /** Max transcript chars sent to the model. */
  transcriptBudget?: number;
  /** Sampling temperature for the critique call. */
  temperature?: number;
  /** Max tokens for the critique response. */
  maxTokens?: number;
  /** Skip model calls entirely (heuristic-only reflection; for tests/offline). */
  offline?: boolean;
  /** Retry count on transient model errors. */
  maxRetries?: number;
}

const DEFAULTS: Required<ReflectorOptions> = {
  transcriptBudget: 8000,
  temperature: 0.2,
  maxTokens: 1600,
  offline: false,
  maxRetries: 1,
};

/** Result of one reflect() pass. */
export interface ReflectionOutcome {
  record: ReflectionArtifact;
  batch: SkillCandidateBatch;
}

export class PostEpisodeReflector {
  private readonly opts: Required<ReflectorOptions>;

  constructor(
    private readonly model: ModelClient | null,
    private readonly store: ReflectionStore,
    options: ReflectorOptions = {},
  ) {
    this.opts = { ...DEFAULTS, ...options };
  }

  /**
   * Reflect on a finished episode. When `offline` (or no model wired) a
   * deterministic heuristic critique is produced instead of a model call —
   * useful for smoke tests and degraded operation.
   */
  async reflect(
    episode: EpisodeRecord,
    trigger: ReflectionTrigger = 'episode_end',
    signal?: AbortSignal,
  ): Promise<ReflectionOutcome> {
    const batch = (
      this.opts.offline || !this.model
        ? heuristicBatch(episode)
        : await this.modelBatch(episode, signal)
    ) as SkillCandidateBatch & { __tokens?: number };
    const record = this.buildRecord(episode, trigger, batch, batch.__tokens ?? 0);
    await this.store.append(record, signal);
    return { record, batch };
  }

  /** Run the model critique and parse/validate into a SkillCandidateBatch. */
  private async modelBatch(episode: EpisodeRecord, signal?: AbortSignal): Promise<SkillCandidateBatch & { __tokens?: number }> {
    let lastError = 'unknown';
    for (let attempt = 0; attempt <= this.opts.maxRetries; attempt++) {
      signal?.throwIfAborted();
      try {
        const res = await this.model!.complete(
          {
            system: SELF_CRITIQUE_SYSTEM,
            messages: [
              { role: 'user', content: buildSelfCritiquePrompt(episode, this.opts.transcriptBudget) },
            ],
            temperature: this.opts.temperature,
            maxTokens: this.opts.maxTokens,
          },
          signal,
        );
        if (!res.ok) {
          lastError = String(res.error);
          continue;
        }
        const parsed = parseModelJson<unknown>(res.value.text);
        if (!parsed.ok) {
          lastError = parsed.error;
          continue;
        }
        const validated = SkillCandidateBatchSchema.safeParse(parsed.value);
        if (!validated.success) {
          lastError = validated.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
          continue;
        }
        return {
          ...validated.data,
          __tokens: (res.value.tokensIn ?? 0) + (res.value.tokensOut ?? 0),
        };
      } catch (err) {
        if (signal?.aborted) throw err;
        lastError = err instanceof Error ? err.message : String(err);
      }
    }
    throw new ReflectionFailedError(`self-critique model call failed: ${lastError}`, {
      episodeId: episode.id,
    });
  }

  /** Assemble + validate the persisted ReflectionRecord from a batch. */
  private buildRecord(
    episode: EpisodeRecord,
    trigger: ReflectionTrigger,
    batch: SkillCandidateBatch,
    tokensUsed: number,
  ): ReflectionArtifact {
    const blamed: number[] = [];
    const credited: number[] = [];
    for (const c of batch.candidates) {
      for (const idx of c.evidenceSteps) {
        if (c.origin === 'failure' && !blamed.includes(idx)) blamed.push(idx);
        if (c.origin === 'success' && !credited.includes(idx)) credited.push(idx);
      }
    }
    const res = ReflectionRecordSchema.safeParse({
      id: l1Id('refl'),
      episodeId: episode.id,
      runId: episode.runId,
      kind: 'post_episode' satisfies ReflectionKind,
      trigger,
      createdAt: nowIso(),
      critique: summarizeCritique(batch),
      verdict: batch.verdict,
      lessons: batch.lessons,
      skillCandidates: batch.candidates.map((c) => c.name),
      blamedSteps: blamed.sort((a, b) => a - b),
      creditedSteps: credited.sort((a, b) => a - b),
      tokensUsed,
      schemaVersion: 1,
    });
    if (!res.success) {
      throw new ReflectionFailedError(
        `reflection record invalid: ${res.error.issues.map((i) => i.message).join('; ')}`,
      );
    }
    return res.data;
  }

  /** Convert a batch's candidates into validated SkillCandidate objects. */
  candidates(batch: SkillCandidateBatch, episode: EpisodeRecord): SkillCandidate[] {
    const out: SkillCandidate[] = [];
    for (const raw of batch.candidates) {
      const res = SkillCandidateSchema.safeParse({ ...raw, taskType: raw.taskType ?? episode.taskType });
      if (res.success) out.push(res.data);
    }
    return out;
  }
}

/** Deterministic heuristic critique for offline/degraded operation. */
export function heuristicBatch(episode: EpisodeRecord): SkillCandidateBatch {
  const errors = episode.steps.filter((s) => s.verdict === 'error');
  const lessons: string[] = [];
  const candidates: SkillCandidate[] = [];
  const failedTools = new Set(errors.map((s) => s.toolName).filter((t): t is string => !!t));

  if (episode.outcome === 'failure' && failedTools.size > 0) {
    lessons.push(`verify tool arguments before invoking: ${[...failedTools].join(', ')}`);
    for (const tool of failedTools) {
      const parsed = SkillCandidateSchema.safeParse({
        name: `validate-${tool}-args`,
        description: `Validate arguments for tool ${tool} before calling it; this episode failed with ${tool} errors.`,
        trigger: `About to call tool ${tool}`,
        procedure: `1. Check required arguments for ${tool}.\n2. Validate types/ranges.\n3. Call ${tool}.\n4. Inspect output for error markers before proceeding.`,
        confidence: 0.4,
        origin: 'failure',
        evidenceSteps: errors.map((s) => s.index),
        tags: [tool, 'validation'],
        taskType: episode.taskType,
      });
      if (parsed.success) candidates.push(parsed.data);
    }
  } else if (episode.outcome === 'success') {
    const tools = [...new Set(episode.steps.filter((s) => s.kind === 'tool_call' && s.toolName).map((s) => s.toolName!))];
    if (tools.length > 0) {
      const parsed = SkillCandidateSchema.safeParse({
        name: `successful-pattern-${tools.join('-').slice(0, 40)}`,
        description: `Tool sequence ${tools.join(' -> ')} led to success on a similar task.`,
        trigger: `Task resembles: ${truncate(episode.taskInput, 160)}`,
        procedure: `Repeat the tool sequence ${tools.join(' -> ')}, verifying each output before the next call.`,
        confidence: 0.5,
        origin: 'success',
        evidenceSteps: episode.steps.filter((s) => s.kind === 'tool_call').map((s) => s.index),
        tags: tools,
        taskType: episode.taskType,
      });
      if (parsed.success) candidates.push(parsed.data);
      lessons.push(`reusable tool sequence: ${tools.join(' -> ')}`);
    }
  }

  const verdict = episode.outcome === 'success'
    ? 'success_confirmed' as const
    : episode.outcome === 'failure'
      ? 'failure_diagnosed' as const
      : 'needs_retry' as const;

  return {
    verdict,
    lessons: lessons.slice(0, 5),
    candidates: candidates.slice(0, 5),
  };
}

/** Compact critique text for the ReflectionRecord (what the model concluded). */
function summarizeCritique(batch: SkillCandidateBatch): string {
  const parts = [`verdict=${batch.verdict}`];
  if (batch.lessons.length > 0) parts.push(`lessons: ${batch.lessons.join(' | ')}`);
  if (batch.candidates.length > 0) {
    parts.push(`proposed skills: ${batch.candidates.map((c) => c.name).join(', ')}`);
  }
  return parts.join('\n');
}
