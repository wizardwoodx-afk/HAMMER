/**
 * L1 (Reflect/Memory/Skill Library) typed error hierarchy.
 * Extends the shared core error base per CONVENTIONS.md — never throw strings.
 */
import { RsiralsError } from '../core/index.js';

/** Stable machine-readable error codes used by the L1 layer. */
export const L1ErrorCode = {
  EpisodeRecordInvalid: 'L1_EPISODE_RECORD_INVALID',
  EpisodeNotFound: 'L1_EPISODE_NOT_FOUND',
  EpisodeStoreFailure: 'L1_EPISODE_STORE_FAILURE',
  EpisodeCompactionFailed: 'L1_EPISODE_COMPACTION_FAILED',
  ReflectionFailed: 'L1_REFLECTION_FAILED',
  SkillCandidateInvalid: 'L1_SKILL_CANDIDATE_INVALID',
  SkillNotFound: 'L1_SKILL_NOT_FOUND',
  SkillVersionConflict: 'L1_SKILL_VERSION_CONFLICT',
  SkillValidationFailed: 'L1_SKILL_VALIDATION_FAILED',
  SkillSaveRejected: 'L1_SKILL_SAVE_REJECTED',
  SkillStoreFailure: 'L1_SKILL_STORE_FAILURE',
  RetrievalFailed: 'L1_RETRIEVAL_FAILED',
  EmbeddingUnavailable: 'L1_EMBEDDING_UNAVAILABLE',
  MemoryBudgetExceeded: 'L1_MEMORY_BUDGET_EXCEEDED',
  MemoryStoreFailure: 'L1_MEMORY_STORE_FAILURE',
  ConsolidationFailed: 'L1_CONSOLIDATION_FAILED',
  SchedulerFailure: 'L1_SCHEDULER_FAILURE',
  EngineAborted: 'L1_ENGINE_ABORTED',
} as const;

export type L1ErrorCodeValue = (typeof L1ErrorCode)[keyof typeof L1ErrorCode];

/** Base class for all errors originating in the L1 layer. */
export class L1Error extends RsiralsError {
  override readonly code: L1ErrorCodeValue;
  override readonly details: Record<string, unknown>;

  constructor(code: L1ErrorCodeValue, message: string, details?: Record<string, unknown>) {
    super(`[l1:${code}] ${message}`, code, details ?? {}, false);
    this.name = 'L1Error';
    this.code = code;
    this.details = details ?? {};
  }
}

/** Thrown when an episode record fails schema validation or structural checks. */
export class EpisodeRecordInvalidError extends L1Error {
  constructor(message: string, details?: Record<string, unknown>) {
    super(L1ErrorCode.EpisodeRecordInvalid, message, details);
    this.name = 'EpisodeRecordInvalidError';
  }
}

/** Thrown when an episode id cannot be resolved in any backing store. */
export class EpisodeNotFoundError extends L1Error {
  constructor(episodeId: string, store: string) {
    super(L1ErrorCode.EpisodeNotFound, `episode '${episodeId}' not found in store '${store}'`, {
      episodeId,
      store,
    });
    this.name = 'EpisodeNotFoundError';
  }
}

/** Wraps low-level persistence failures (I/O, corrupt lines, lock contention). */
export class EpisodeStoreFailureError extends L1Error {
  constructor(message: string, cause?: unknown, details?: Record<string, unknown>) {
    super(L1ErrorCode.EpisodeStoreFailure, message, { ...details, cause: describe(cause) });
    this.name = 'EpisodeStoreFailureError';
    if (cause instanceof Error) this.cause = cause;
  }
}

/** Thrown when summarization/compaction of old episodes cannot complete. */
export class EpisodeCompactionFailedError extends L1Error {
  constructor(message: string, details?: Record<string, unknown>) {
    super(L1ErrorCode.EpisodeCompactionFailed, message, details);
    this.name = 'EpisodeCompactionFailedError';
  }
}

/** Thrown when the ModelClient-driven reflection loop fails or returns unusable output. */
export class ReflectionFailedError extends L1Error {
  constructor(message: string, details?: Record<string, unknown>) {
    super(L1ErrorCode.ReflectionFailed, message, details);
    this.name = 'ReflectionFailedError';
  }
}

/** Thrown when a proposed skill candidate fails Zod validation. */
export class SkillCandidateInvalidError extends L1Error {
  constructor(message: string, details?: Record<string, unknown>) {
    super(L1ErrorCode.SkillCandidateInvalid, message, details);
    this.name = 'SkillCandidateInvalidError';
  }
}

/** Thrown when a skill id cannot be resolved in the registry. */
export class SkillNotFoundError extends L1Error {
  constructor(skillId: string) {
    super(L1ErrorCode.SkillNotFound, `skill '${skillId}' not found`);
    this.name = 'SkillNotFoundError';
  }
}

/** Optimistic-concurrency violation on versioned skill updates. */
export class SkillVersionConflictError extends L1Error {
  constructor(skillId: string, expectedVersion: number, actualVersion: number) {
    super(
      L1ErrorCode.SkillVersionConflict,
      `skill '${skillId}' version conflict: expected ${expectedVersion}, actual ${actualVersion}`,
      { skillId, expectedVersion, actualVersion },
    );
    this.name = 'SkillVersionConflictError';
  }
}

/** Thrown when a skill body/metadata fails structural validation before use. */
export class SkillValidationFailedError extends L1Error {
  constructor(message: string, details?: Record<string, unknown>) {
    super(L1ErrorCode.SkillValidationFailed, message, details);
    this.name = 'SkillValidationFailedError';
  }
}

/** Thrown when the SAGE Save policy rejects a skill for insufficient evidence. */
export class SkillSaveRejectedError extends L1Error {
  constructor(message: string, details?: Record<string, unknown>) {
    super(L1ErrorCode.SkillSaveRejected, message, details);
    this.name = 'SkillSaveRejectedError';
  }
}

/** Wraps persistence failures in the skill store. */
export class SkillStoreFailureError extends L1Error {
  constructor(message: string, cause?: unknown, details?: Record<string, unknown>) {
    super(L1ErrorCode.SkillStoreFailure, message, { ...details, cause: describe(cause) });
    this.name = 'SkillStoreFailureError';
    if (cause instanceof Error) this.cause = cause;
  }
}

/** Thrown when hybrid (embedding + BM25) retrieval cannot be satisfied. */
export class RetrievalFailedError extends L1Error {
  constructor(message: string, details?: Record<string, unknown>) {
    super(L1ErrorCode.RetrievalFailed, message, details);
    this.name = 'RetrievalFailedError';
  }
}

/** Thrown when an EmbeddingProvider port is required but missing or failing. */
export class EmbeddingUnavailableError extends L1Error {
  constructor(message: string) {
    super(L1ErrorCode.EmbeddingUnavailable, message);
    this.name = 'EmbeddingUnavailableError';
  }
}

/** Thrown when a WorkingMemory write would exceed its token/entry budget. */
export class MemoryBudgetExceededError extends L1Error {
  constructor(message: string, details?: Record<string, unknown>) {
    super(L1ErrorCode.MemoryBudgetExceeded, message, details);
    this.name = 'MemoryBudgetExceededError';
  }
}

/** Wraps persistence failures in the memory stores. */
export class MemoryStoreFailureError extends L1Error {
  constructor(message: string, cause?: unknown, details?: Record<string, unknown>) {
    super(L1ErrorCode.MemoryStoreFailure, message, { ...details, cause: describe(cause) });
    this.name = 'MemoryStoreFailureError';
    if (cause instanceof Error) this.cause = cause;
  }
}

/** Thrown when the near-duplicate merge/consolidation job fails. */
export class ConsolidationFailedError extends L1Error {
  constructor(message: string, details?: Record<string, unknown>) {
    super(L1ErrorCode.ConsolidationFailed, message, details);
    this.name = 'ConsolidationFailedError';
  }
}

/** Thrown when the periodic reflection scheduler cannot be started/stopped. */
export class SchedulerFailureError extends L1Error {
  constructor(message: string, details?: Record<string, unknown>) {
    super(L1ErrorCode.SchedulerFailure, message, details);
    this.name = 'SchedulerFailureError';
  }
}

/** Thrown when the L1 engine loop is aborted mid-flight. */
export class EngineAbortedError extends L1Error {
  constructor(message: string, details?: Record<string, unknown>) {
    super(L1ErrorCode.EngineAborted, message, details);
    this.name = 'EngineAbortedError';
  }
}

function describe(cause: unknown): string | undefined {
  if (cause === undefined || cause === null) return undefined;
  if (cause instanceof Error) return `${cause.name}: ${cause.message}`;
  try {
    return JSON.stringify(cause);
  } catch {
    return String(cause);
  }
}
