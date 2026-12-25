// DeepSeek provider adapter — OpenAI-compatible API over the "deepseek" transport.
/**
 * DeepSeek provider adapter (transport id `"deepseek"`).
 *
 * DeepSeek exposes an OpenAI-compatible chat API, so this adapter shares the
 * OpenAI message and usage conventions with one DeepSeek-specific addition:
 * cached input tokens are reported as `prompt_cache_hit_tokens` (DeepSeek's
 * naming) rather than OpenAI's `prompt_tokens_details.cached_tokens` — both
 * are probed, in that order.
 *
 * 1. **Message shaping.** System stays role `"system"` FIRST (native support);
 *    hoisted and order-preserving like every adapter.
 * 2. **JSON mode.** `response_format: json_object` is supported → the
 *    transport `jsonMode` flag is set AND the strict-JSON instruction from
 *    `structured.ts` is appended (valid JSON ≠ the right shape).
 * 3. **Usage extraction.** `raw.usage.{prompt_tokens, completion_tokens}`
 *    plus `prompt_cache_hit_tokens`; documented `estimateTokens` fallback.
 *
 * DeepSeek's cache pricing is the reason it earns a small-tier fallback slot
 * in the default routing table (Spec §5.5 U5: cache hit-rate economics).
 * `ready()` is honest: false until the shell wires a transport.
 */

import type { ChatMessage } from "../../shared/gateway";
import { ModelCallError, ValidationError } from "../../shared/errors";
import { estimateTokens } from "../../shared/text";
import type {
  LlmTransport,
  LlmTransportResponse,
} from "../../host/llm";
import type {
  AdapterRequest,
  GatewayTransportRequest,
  ProviderAdapter,
  ProviderAttempt,
  ProviderUsage,
} from "../types";

/** Transport id this adapter binds to. */
export const DEEPSEEK_TRANSPORT_ID = "deepseek";

/** Canonical DeepSeek family model (overridable via the routing table). */
export const DEEPSEEK_DEFAULT_MODEL = "deepseek-chat";

// ---------------------------------------------------------------------------
// Raw payload narrowing helpers
// ---------------------------------------------------------------------------

/**
 * Narrow an unknown value to a plain record (no arrays, no null).
 *
 * SAFETY: documented parse boundary for raw provider payloads — every field
 * read below re-narrows before use.
 */
function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

/** Finite non-negative number or undefined. */
function finiteNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return value;
  }
  return undefined;
}

/** Dig `raw.usage` out of an arbitrary raw payload (OpenAI-compatible shape). */
function rawUsage(raw: unknown): Record<string, unknown> | undefined {
  const root = asRecord(raw);
  if (!root) return undefined;
  return asRecord(root.usage);
}

// ---------------------------------------------------------------------------
// Message shaping
// ---------------------------------------------------------------------------

/**
 * Append a JSON instruction to the last user message (or a fresh user turn
 * when the conversation does not end with one).
 */
function appendInstruction(messages: readonly ChatMessage[], instruction: string): ChatMessage[] {
  if (messages.length === 0) {
    return [{ role: "user", content: instruction }];
  }
  const last = messages[messages.length - 1]!;
  if (last.role === "user") {
    const out = messages.slice(0, -1);
    out.push({ role: "user", content: `${last.content}\n\n${instruction}` });
    return out;
  }
  const out = [...messages];
  out.push({ role: "user", content: instruction });
  return out;
}

/**
 * Shape gateway messages into the DeepSeek transport's message list.
 *
 * System messages stay role `"system"` and are hoisted to the front in
 * original order (joined with blank lines when several); user/assistant
 * messages pass through verbatim. Identical to the OpenAI shape.
 *
 * @param messages - gateway-level chat messages
 * @param jsonInstruction - strict-JSON instruction to append (optional)
 * @returns the transport-ready message list (never empty)
 */
export function toDeepSeekMessageList(
  messages: readonly ChatMessage[],
  jsonInstruction?: string,
): ChatMessage[] {
  const systemParts: string[] = [];
  const rest: ChatMessage[] = [];
  for (const msg of messages) {
    if (msg.role === "system") {
      systemParts.push(msg.content);
    } else {
      rest.push({ role: msg.role, content: msg.content });
    }
  }
  let out: ChatMessage[] = rest;
  if (systemParts.length > 0) {
    out = [{ role: "system", content: systemParts.join("\n\n") }, ...rest];
  }
  if (jsonInstruction) {
    out = appendInstruction(out, jsonInstruction);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Usage extraction
// ---------------------------------------------------------------------------

/**
 * Extract usage from a DeepSeek transport response.
 *
 * Priority (documented fallback chain):
 * 1. Transport-normalized `response.usage` with both token counts present.
 * 2. OpenAI-compatible `raw.usage.{prompt_tokens, completion_tokens}` with
 *    cached input from `prompt_cache_hit_tokens` (DeepSeek naming), falling
 *    back to OpenAI's `prompt_tokens_details.cached_tokens`.
 * 3. `estimateTokens` over request/response text (documented fallback).
 *
 * @param response - the transport response
 * @param requestText - full request text (for the estimation fallback)
 * @returns usage with provenance marker
 */
export function extractDeepSeekUsage(
  response: LlmTransportResponse,
  requestText: string,
): ProviderUsage {
  // 1. Transport-normalized usage.
  const normalized = response.usage;
  if (
    normalized &&
    typeof normalized.inputTokens === "number" &&
    typeof normalized.outputTokens === "number" &&
    Number.isFinite(normalized.inputTokens) &&
    Number.isFinite(normalized.outputTokens)
  ) {
    return {
      inputTokens: normalized.inputTokens,
      outputTokens: normalized.outputTokens,
      cachedInputTokens:
        typeof normalized.cachedInputTokens === "number" && Number.isFinite(normalized.cachedInputTokens)
          ? normalized.cachedInputTokens
          : undefined,
      source: "provider",
    };
  }

  // 2. OpenAI-compatible raw usage with DeepSeek's cache fields.
  const usage = rawUsage(response.raw);
  if (usage) {
    const prompt = finiteNumber(usage.prompt_tokens);
    const completion = finiteNumber(usage.completion_tokens);
    if (prompt !== undefined && completion !== undefined) {
      const cacheHit = finiteNumber(usage.prompt_cache_hit_tokens);
      let cached: number | undefined = cacheHit;
      if (cacheHit === undefined) {
        const details = asRecord(usage.prompt_tokens_details);
        cached = details ? finiteNumber(details.cached_tokens) : undefined;
      }
      return {
        inputTokens: prompt,
        outputTokens: completion,
        cachedInputTokens: cached,
        source: "provider",
      };
    }
  }

  // 3. Documented estimation fallback.
  return {
    inputTokens: estimateTokens(requestText),
    outputTokens: estimateTokens(response.text),
    cachedInputTokens: undefined,
    source: "estimated",
  };
}


/** Usage fields this adapter reads, in priority order (diagnostics/UI). */
/** Usage fields this adapter reads, in priority order (diagnostics/UI). */
export const DEEPSEEK_USAGE_FIELDS: readonly string[] = [
    "usage (transport-normalized inputTokens/outputTokens)",
    'raw.usage.prompt_tokens',
    'raw.usage.completion_tokens',
    "raw.usage.prompt_cache_hit_tokens",
    "raw.usage.prompt_tokens_details.cached_tokens",
    "(fallback) estimateTokens over request/response text",
];

/**
 * Human-facing wire-format description for the settings UI's provider
 * details panel: how messages are shaped, how JSON mode is implemented,
 * where usage numbers come from.
 */
export function describeDeepseekWireFormat(): string {
  return [
    "DeepSeek (OpenAI-compatible) conventions:",
    "- the system message STAYS role 'system' as the FIRST message (native support)",
    "- user/assistant messages pass through verbatim",
    "- jsonMode: native response_format json_object via the transport flag, PLUS the strict-JSON instruction for the shape contract",
    "- maxTokens/temperature pass through to the transport",
    "- usage: raw.usage {prompt_tokens, completion_tokens} when reported; estimateTokens fallback otherwise",
    "- cachedInputTokens: raw.usage.prompt_cache_hit_tokens (DeepSeek naming), OpenAI cached_tokens as fallback",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// The adapter
// ---------------------------------------------------------------------------

/**
 * DeepSeek provider adapter over the transport registered as `"deepseek"`.
 * Holds only the transport map — readiness is delegated to the transport.
 */
export class DeepSeekProvider implements ProviderAdapter {
  readonly id = DEEPSEEK_TRANSPORT_ID;
  readonly kind = "deepseek" as const;
  readonly label = "DeepSeek";
  readonly defaultModel = DEEPSEEK_DEFAULT_MODEL;
  /** Whether the transport's jsonMode flag triggers native JSON-constrained output. */
  readonly supportsNativeJsonMode = true;

  private readonly transports: Map<string, LlmTransport>;

  constructor(transports: Map<string, LlmTransport>) {
    this.transports = transports;
  }

  /** True when a DeepSeek transport is registered AND reports ready. */
  ready(): boolean {
    const transport = this.transports.get(DEEPSEEK_TRANSPORT_ID);
    if (!transport) return false;
    try {
      return transport.ready();
    } catch {
      // A throwing readiness probe means not ready — never fatal.
      return false;
    }
  }

  /** Static provider row for UIs that render before a Gateway exists. */
  info(): { id: string; kind: "deepseek"; label: string; enabled: true; ready: boolean } {
    return { id: this.id, kind: this.kind, label: this.label, enabled: true, ready: this.ready() };
  }

  /**
   * Execute one attempt through the DeepSeek transport.
   *
   * @param req - adapter request (messages, JSON contract, sampling params)
   * @param transport - the resolved DeepSeek transport
   * @returns the attempt (text + extracted usage + raw payload)
   * @throws {ValidationError} when the request is malformed
   * @throws {ModelCallError} wrapping transport failures (retryable by policy)
   */
  async complete(req: AdapterRequest, transport: LlmTransport): Promise<ProviderAttempt> {
    if (req.messages.length === 0) {
      throw new ValidationError(
        'gateway.empty_messages',
        "DeepSeek call requires at least one message",
        { provider: this.id, task: req.task },
      );
    }

    const requestText = req.messages.map((m) => m.content).join("\n");
    const messages = toDeepSeekMessageList(
      req.messages,
      req.jsonMode ? req.jsonInstruction : undefined,
    );

    let response: LlmTransportResponse;
    try {
      // GatewayTransportRequest extends LlmTransportRequest with gateway
      // bookkeeping fields (idempotencyKey) — transports may ignore them.
      const transportRequest: GatewayTransportRequest = {
        messages,
        // DeepSeek supports the OpenAI json_object response format.
        jsonMode: this.supportsNativeJsonMode && req.jsonMode ? true : undefined,
        model: req.model,
        maxTokens: req.maxTokens,
        temperature: req.temperature,
        signal: req.signal,
        idempotencyKey: req.idempotencyKey,
      };
      response = await transport.complete(transportRequest);
    } catch (error) {
      if (error instanceof ValidationError) throw error;
      throw new ModelCallError(
        `deepseek transport call failed: ${error instanceof Error ? error.message : String(error)}`,
        { provider: this.id, model: req.model, task: req.task },
        error,
      );
    }

    if (typeof response.text !== "string") {
      throw new ModelCallError(
        "deepseek transport returned a non-string completion",
        { provider: this.id, model: req.model, textType: typeof response.text },
      );
    }

    return {
      provider: this.id,
      model: req.model,
      text: response.text,
      usage: extractDeepSeekUsage(response, requestText),
      raw: response.raw,
    };
  }
}
