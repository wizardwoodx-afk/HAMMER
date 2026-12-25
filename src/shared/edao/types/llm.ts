/**
 * shared/types/llm.ts — LLM provider contracts.
 */

import type { Iso8601, PrefixedId } from './ids';
import type { LlmProviderKind } from './agent';

/** One message in a provider conversation. */
export interface LlmMessage {
  readonly role: 'system' | 'user' | 'assistant' | 'tool';
  readonly content: string;
  readonly toolCallId: PrefixedId | null;
  readonly name: string | null;
}

/** A tool advertised to the model. */
export interface LlmToolOffer {
  readonly toolId: string;
  readonly title: string;
  readonly description: string;
}

/** A provider completion request. */
export interface LlmRequest {
  readonly messages: readonly LlmMessage[];
  readonly tools: readonly LlmToolOffer[];
  readonly temperature: number;
  readonly maxTokens: number;
  readonly seed: number;
}

/** A tool call the model wants made. */
export interface LlmToolUse {
  readonly toolId: string;
  readonly argsJson: string;
  readonly note: string | null;
}

/** A provider completion. */
export interface LlmResponse {
  readonly text: string;
  readonly toolUses: readonly LlmToolUse[];
  readonly usage: { readonly tokensIn: number; readonly tokensOut: number; readonly cost: number };
  readonly provider: LlmProviderKind;
  readonly model: string;
  readonly finishReason: 'stop' | 'tool_use' | 'length' | 'error';
  readonly latencyMs: number;
}

/** Provider availability record. */
export interface ProviderStatus {
  readonly kind: LlmProviderKind;
  readonly model: string;
  readonly enabled: boolean;
  readonly apiKeyEnvVar: string | null;
  readonly priority: number;
  readonly healthy: boolean;
  readonly lastError: string | null;
}

/** One kernel run step. */
export interface RunStep {
  readonly stepId: PrefixedId;
  readonly runId: PrefixedId;
  readonly index: number;
  readonly promptDigest: string;
  readonly responseDigest: string;
  readonly toolCalls: readonly PrefixedId[];
  readonly tokensIn: number;
  readonly tokensOut: number;
  readonly cost: number;
  readonly at: Iso8601;
}

/** Kernel run request. */
export interface RunRequest {
  readonly agentId: PrefixedId;
  readonly instruction: string;
  readonly context: Readonly<Record<string, string>>;
  readonly priorSteps: readonly RunStep[];
  readonly maxSteps: number;
}

/** Kernel run outcome. */
export interface RunOutcome {
  readonly runId: PrefixedId;
  readonly agentId: PrefixedId;
  readonly state: 'completed' | 'failed' | 'budget_exhausted' | 'cancelled';
  readonly finalText: string;
  readonly steps: readonly RunStep[];
  readonly totalTokensIn: number;
  readonly totalTokensOut: number;
  readonly totalCost: number;
  readonly startedAt: Iso8601;
  readonly finishedAt: Iso8601;
}
