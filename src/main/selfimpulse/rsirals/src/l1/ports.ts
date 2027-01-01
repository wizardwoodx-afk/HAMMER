/**
 * L1-local ports (per task contract: the L1 layer declares the ModelClient /
 * EmbeddingProvider / event-bus interfaces it consumes). Infra binds these to
 * real SDK clients; core's rich ModelClient can be adapted onto `ModelClient`
 * here without the domain layer knowing about SDK shapes.
 */
import type { Result } from '../core/errors/result.js';

/** One chat-style completion request (Reflexion prompts, extraction, etc.). */
export interface L1CompletionRequest {
  /** System prompt for the call. */
  system?: string;
  /** Chat messages; content is plain text (L1 never requests tool use). */
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  /** Sampling temperature (reflection uses low values for determinism). */
  temperature?: number;
  /** Max tokens for the completion. */
  maxTokens?: number;
}

/** Completion response with token accounting for budget telemetry. */
export interface L1Completion {
  text: string;
  tokensIn?: number;
  tokensOut?: number;
}

/**
 * The L1 ModelClient port. Implementations must return a Result (never throw
 * for provider errors) and honor AbortSignal cancellation.
 */
export interface ModelClient {
  complete(
    request: L1CompletionRequest,
    signal?: AbortSignal,
  ): Promise<Result<L1Completion, unknown>>;
}

/**
 * Embedding port used by hybrid skill retrieval and memory dedupe.
 * Vectors need not be normalized; consumers cosine-compare.
 */
export interface EmbeddingProvider {
  /** Embed a batch of texts; result order matches input order. */
  embed(texts: string[], signal?: AbortSignal): Promise<Result<number[][], unknown>>;
}

/**
 * Minimal event-bus port for L1 lifecycle events. The full core EventBus is
 * adapted onto this by infra; tests may use plain recorders.
 */
export interface L1EventBus {
  emit(type: string, payload: unknown): void;
}

/** Topics emitted by the L1 layer (typed keys for observability dashboards). */
export const L1_TOPICS = {
  episodeRecorded: 'l1.episode.recorded',
  reflectionCompleted: 'l1.reflection.completed',
  skillsCreated: 'l1.skills.created',
  skillsUpdated: 'l1.skills.updated',
  edgeActions: 'l1.edge.actions',
  memoryWritten: 'l1.memory.written',
  error: 'l1.error',
} as const;

export type L1Topic = (typeof L1_TOPICS)[keyof typeof L1_TOPICS];
