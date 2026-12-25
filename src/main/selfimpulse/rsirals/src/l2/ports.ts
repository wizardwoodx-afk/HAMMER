/**
 * L2 ports — the ONLY boundary types through which the RL layer talks to L1
 * (skill library, experience buffer) and to model backends (infra). Declared
 * locally per the L2 brief so L2 never imports L1/infra modules directly.
 * CONVENTIONS.md: LLM providers always behind a ModelClient port.
 */
import type { Skill, SkillLibraryEntry } from '../core/index.js';
import type { RolloutToolCall, RolloutTurn } from './types.js';

// ---------------------------------------------------------------------------
// ModelClient
// ---------------------------------------------------------------------------

/** Options attached to every sampling call. */
export interface ModelSamplingOptions {
  temperature: number;
  topP: number;
  maxTokens: number;
  seed?: number;
  /** Optional stop sequences (rollouts use them for terminal answers). */
  stopSequences?: readonly string[];
}

/** Result of one assistant completion. */
export interface ModelCompletion {
  content: string;
  toolCalls?: readonly RolloutToolCall[];
  /** Per-token logprobs of the completion (PPO export mode when present). */
  logprobs?: readonly number[];
  promptTokens: number;
  completionTokens: number;
  /** Finish reason: 'stop' | 'tool_calls' | 'length' | 'aborted'. */
  finishReason?: 'stop' | 'tool_calls' | 'length' | 'aborted';
}

/**
 * ModelClient port (implemented by infra/model-client). The L2 layer programs
 * exclusively against this interface — never against provider SDKs.
 */
export interface ModelClient {
  /** Run one assistant turn given full conversation history. */
  complete(
    turns: readonly RolloutTurn[],
    opts: ModelSamplingOptions,
    signal?: AbortSignal,
  ): Promise<ModelCompletion>;
  /** Reference-policy logprob scoring for PPO/KL export modes (optional). */
  scoreLogprobs?(
    turns: readonly RolloutTurn[],
    targetTurnIndex: number,
    signal?: AbortSignal,
  ): Promise<readonly number[]>;
  /** Cheap capability probe used by the rollout engine to pick modes. */
  supportsLogprobs?(): boolean;
}

// ---------------------------------------------------------------------------
// SkillLibrary (L1 port)
// ---------------------------------------------------------------------------

/** Query result with relevance score, as returned by L1 retrieval. */
export interface SkillRetrievalHit {
  readonly entry: SkillLibraryEntry;
  readonly score: number;
}

/**
 * SkillLibrary port (implemented by L1 skill-library). The RL layer reads
 * skills for conditioning and reports reuse outcomes for SAGE Eq.1 bookkeeping.
 */
export interface SkillLibrary {
  /** Top-k retrieval by semantic/BM25 relevance. */
  retrieve(query: string, k: number, signal?: AbortSignal): Promise<readonly SkillRetrievalHit[]>;
  /** Fetch one skill by id. */
  getSkill(id: string, signal?: AbortSignal): Promise<Skill | undefined>;
  /** Report a rollout's use of a skill (drives skill success stats in L1). */
  recordUsage(skillId: string, trajectoryId: string, success: boolean, signal?: AbortSignal): Promise<void>;
  /** Number of live skills (used by conditioning budget logic). */
  count(signal?: AbortSignal): Promise<number>;
}

// ---------------------------------------------------------------------------
// ExperienceBuffer (L1 port)
// ---------------------------------------------------------------------------

/** One recorded experience as stored by the L1 experience buffer. */
export interface ExperienceRecord {
  readonly experienceId: string;
  readonly taskId: string;
  readonly trajectoryId: string;
  readonly epoch: number;
  readonly reward: number;
  /** Serialised trajectory (JSONL-safe projection of a RolloutTrajectory). */
  readonly transcript: string;
  readonly skillsUsed: readonly string[];
  readonly createdAt: number;
}

/**
 * ExperienceBuffer port (implemented by the L1 episode/experience store). L2
 * pushes shaped trajectories in and samples curated batches back out.
 */
export interface ExperienceBuffer {
  /** Appends one experience; returns the assigned id. */
  append(experience: Omit<ExperienceRecord, 'experienceId' | 'createdAt'>, signal?: AbortSignal): Promise<string>;
  /** Most-recent-first bounded scan. */
  latest(n: number, signal?: AbortSignal): Promise<readonly ExperienceRecord[]>;
  /** All experiences for one task (replay/analysis). */
  byTask(taskId: string, signal?: AbortSignal): Promise<readonly ExperienceRecord[]>;
  /** Number of stored experiences. */
  size(signal?: AbortSignal): Promise<number>;
  /** Drops experiences older than the given epoch (staleness curation). */
  dropOlderThanEpoch(epoch: number, signal?: AbortSignal): Promise<number>;
}

// ---------------------------------------------------------------------------
// Back-compat aliases (existing L2 code + tests use these names)
// ---------------------------------------------------------------------------

export type RLModelClient = ModelClient;
export type RLSkillLibraryPort = SkillLibrary;
