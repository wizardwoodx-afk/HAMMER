/**
 * LLM transport port — the provider call boundary.
 *
 * The engine's gateway (providers, retries, fallbacks, budgets) calls
 * transports; the application shell implements them. In SelfImpulse the
 * provider transports live in the desktop shell, never inside the engine
 * (CONVENTIONS §1).
 *
 * Transports are intentionally thin: one call, no retries (the gateway owns
 * retry policy), no budget (the gateway guards pre-call), streaming optional.
 */

import type { ChatMessage } from "../shared/gateway";

/** How the transport should interpret a system message. */
export type SystemRoleStyle = "system" | "assistant";

export interface LlmUsage {
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
}

export interface LlmTransportRequest {
  messages: ChatMessage[];
  /** Provider-side model name; transports may ignore for single-model providers. */
  model?: string;
  maxTokens?: number;
  temperature?: number;
  /** Ask the provider for JSON-constrained output when supported. */
  jsonMode?: boolean;
  /** Emit incremental text; optional — gateway works without it. */
  onDelta?: (delta: string) => void;
  signal?: AbortSignal;
}

export interface LlmTransportResponse {
  text: string;
  usage?: LlmUsage;
  /** Raw provider payload for diagnostics (pre-redaction happens upstream). */
  raw?: unknown;
}

/**
 * A single LLM provider transport. `id` matches provider ids in the routing
 * table (`zai`, `anthropic`, `openai`, `deepseek`, `google`, `local`).
 */
export interface LlmTransport {
  id: string;
  label: string;
  /** True when a working credential/configuration exists. */
  ready(): boolean;
  complete(req: LlmTransportRequest): Promise<LlmTransportResponse>;
}

/** Factory signature the shell registers per provider id. */
export type LlmTransportFactory = () => LlmTransport;
