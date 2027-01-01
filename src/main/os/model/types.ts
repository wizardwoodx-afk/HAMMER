/**
 * SelfImpulse OS — model/types
 *
 * The swappable model layer. Three drivers:
 *   zai     — the sandbox SDK (real model, thinking disabled, fast)
 *   openai  — any OpenAI-compatible endpoint (BYO key/base URL)
 *   sim     — the deterministic persona engine (offline, never fails)
 *
 * Drivers receive ONE space's data only (context builder guarantees it) and
 * return either text, tool calls, or both — the loop drives execution; the
 * model never executes anything.
 */

import type { Space } from "../kernel/space";
import type { ProvenanceLedger } from "../policy/types";

export type ModelTurn = "fast" | "strong";

export interface ModelChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  toolCallId?: string;
  toolName?: string;
}

export interface ModelToolSpec {
  name: string;
  description: string;
  /** JSON schema for the arguments (derived from the zod input). */
  parameters: Record<string, unknown>;
}

export interface ModelToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface ModelRequest {
  space: Space;
  system: string;
  messages: readonly ModelChatMessage[];
  tools: readonly ModelToolSpec[];
  turn: ModelTurn;
  /** Hard ceiling on output characters (enforced by drivers). */
  maxOutputChars: number;
}

export interface ModelResponse {
  text: string | null;
  toolCalls: readonly ModelToolCall[];
  provider: string;
  model: string;
  latencyMs: number;
  /** Cost units for the task budget (0 for sim). */
  costUnits: number;
  degraded: boolean;
}

export interface ModelDriver {
  readonly id: string;
  readonly modelTag: string;
  available(): boolean;
  complete(request: ModelRequest): Promise<ModelResponse>;
  /** Streamed deltas for chat rendering (sim streams in chunks too). */
  stream(request: ModelRequest, onDelta: (delta: string) => void): Promise<ModelResponse>;
}

/** Router: cheap model for sorting/summaries, strong model for hard work. */
export interface ModelRouter {
  readonly id: string;
  driverFor(turn: ModelTurn, opts: { taskComplexity: number }): ModelDriver;
}

export interface CostLedgerRow {
  at: string;
  space: Space;
  provider: string;
  model: string;
  costUnits: number;
  taskId: string | null;
}

export interface CostLedger {
  record(row: CostLedgerRow): void;
  totalFor(space: Space): number;
  totalForTask(taskId: string): number;
  recent(limit: number): readonly CostLedgerRow[];
}

/** Fallback chain: primary -> equal-terms provider -> sim (never stall). */
export interface ModelFailurePolicy {
  readonly maxAttempts: number;
  readonly fallbackOrder: readonly string[];
  timeoutMs: number;
}
