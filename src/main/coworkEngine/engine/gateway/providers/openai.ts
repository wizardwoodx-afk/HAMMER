// OpenAI provider adapter — GPT families over the "openai" transport.
/**
 * OpenAI provider adapter (transport id `"openai"`).
 *
 * OpenAI API conventions:
 *
 * 1. **Message shaping.** The system message stays role `"system"` FIRST
 *    (the OpenAI Chat Completions API accepts system natively; the shell's
 *    transport passes it through). Mid-conversation system messages are
 *    hoisted to the front, order-preserving, joined with blank lines.
 * 2. **JSON mode.** The API supports `response_format: json_object`, which
 *    the transport exposes through the `jsonMode` flag. Native mode only
 *    guarantees VALID JSON — not the SHAPE — so the adapter ALSO appends the
 *    strict-JSON instruction from `structured.ts` (belt and braces).
 * 3. **Usage extraction.** OpenAI-style `raw.usage`
 *    `{prompt_tokens, completion_tokens}` with cached tokens from
 *    `prompt_tokens_details.cached_tokens`; documented `estimateTokens`
 *    fallback when the platform reports nothing.
 *
 * `ready()` is honest: false until the shell registers an `"openai"`
 * transport with a usable credential.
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
export const OPENAI_TRANSPORT_ID = "openai";

/** Canonical OpenAI family model (overridable via the routing table). */
export const OPENAI_DEFAULT_MODEL = "gpt-4o";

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

/** Dig `raw.usage` out of an arbitrary raw payload (OpenAI chat shape). */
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
 * Shape gateway messages into the OpenAI transport's message list.
 *
 * System messages stay role `"system"` and are hoisted to the front in
 * original order (joined with blank lines when several); user/assistant
 * messages pass through verbatim.
 *
 * @param messages - gateway-level chat messages
 * @param jsonInstruction - strict-JSON instruction to append (optional)
 * @returns the transport-ready message list (never empty)
 */
export function toOpenAiMessageList(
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
 * Extract usage from an OpenAI transport response.
 *
 * Priority (documented fallback chain):
 * 1. Transport-normalized `response.usage` with both token counts present.
 * 2. OpenAI-style `raw.usage.{prompt_tokens, completion_tokens}` with
 *    `prompt_tokens_details.cached_tokens` for the cached share.
 * 3. `estimateTokens` over request/response text (documented fallback).
 *
 * @param response - the transport response
 * @param requestText - full request text (for the estimation fallback)
 * @returns usage with provenance marker
 */
export function extractOpenAiUsage(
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

  // 2. OpenAI-style raw usage.
  const usage = rawUsage(response.raw);
  if (usage) {
    const prompt = finiteNumber(usage.prompt_tokens);
    const completion = finiteNumber(usage.completion_tokens);
    if (prompt !== undefined && completion !== undefined) {
      const details = asRecord(usage.prompt_tokens_details);
      const cached = details ? finiteNumber(details.cached_tokens) : undefined;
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
export const OPENAI_USAGE_FIELDS: readonly string[] = [
    "usage (transport-normalized inputTokens/outputTokens)",
    'raw.usage.prompt_tokens',
    'raw.usage.completion_tokens',
    "raw.usage.prompt_tokens_details.cached_tokens",
    "(fallback) estimateTokens over request/response text",
];

/**
 * Human-facing wire-format description for the settings UI's provider
 * details panel: how messages are shaped, how JSON mode is implemented,
 * where usage numbers come from.
 */
export function describeOpenAiWireFormat(): string {
  return [
    "OpenAI Chat Completions conventions:",
    "- the system message STAYS role 'system' as the FIRST message (native support)",
    "- user/assistant messages pass through verbatim",
    "- jsonMode: native response_format json_object via the transport flag, PLUS the strict-JSON instruction for the shape contract",
    "- maxTokens/temperature pass through to the transport",
    "- usage: raw.usage {prompt_tokens, completion_tokens} when reported; estimateTokens fallback otherwise",
    "- cachedInputTokens: raw.usage.prompt_tokens_details.cached_tokens when reported",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// The adapter
// ---------------------------------------------------------------------------

/**
 * OpenAI provider adapter over the transport registered as `"openai"`.
 * Holds only the transport map — readiness is delegated to the transport.
 */
export class OpenAiProvider implements ProviderAdapter {
  readonly id = OPENAI_TRANSPORT_ID;
  readonly kind = "openai" as const;
  readonly label = "OpenAI (GPT)";
  readonly defaultModel = OPENAI_DEFAULT_MODEL;
  /** Whether the transport's jsonMode flag triggers native JSON-constrained output. */
  readonly supportsNativeJsonMode = true;

  private readonly transports: Map<string, LlmTransport>;

  constructor(transports: Map<string, LlmTransport>) {
    this.transports = transports;
  }

  /** True when an OpenAI transport is registered AND reports ready. */
  ready(): boolean {
    const transport = this.transports.get(OPENAI_TRANSPORT_ID);
    if (!transport) return false;
    try {
      return transport.ready();
    } catch {
      // A throwing readiness probe means not ready — never fatal.
      return false;
    }
  }

  /** Static provider row for UIs that render before a Gateway exists. */
  info(): { id: string; kind: "openai"; label: string; enabled: true; ready: boolean } {
    return { id: this.id, kind: this.kind, label: this.label, enabled: true, ready: this.ready() };
  }

  /**
   * Execute one attempt through the OpenAI transport.
   *
   * @param req - adapter request (messages, JSON contract, sampling params)
   * @param transport - the resolved OpenAI transport
   * @returns the attempt (text + extracted usage + raw payload)
   * @throws {ValidationError} when the request is malformed
   * @throws {ModelCallError} wrapping transport failures (retryable by policy)
   */
  async complete(req: AdapterRequest, transport: LlmTransport): Promise<ProviderAttempt> {
    if (req.messages.length === 0) {
      throw new ValidationError(
        'gateway.empty_messages',
        "OpenAI call requires at least one message",
        { provider: this.id, task: req.task },
      );
    }

    const requestText = req.messages.map((m) => m.content).join("\n");
    const messages = toOpenAiMessageList(
      req.messages,
      req.jsonMode ? req.jsonInstruction : undefined,
    );

    let response: LlmTransportResponse;
    try {
      // GatewayTransportRequest extends LlmTransportRequest with gateway
      // bookkeeping fields (idempotencyKey) — transports may ignore them.
      const transportRequest: GatewayTransportRequest = {
        messages,
        // Native json_object mode: valid JSON guaranteed; the appended
        // instruction carries the SHAPE contract on top.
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
        `openai transport call failed: ${error instanceof Error ? error.message : String(error)}`,
        { provider: this.id, model: req.model, task: req.task },
        error,
      );
    }

    if (typeof response.text !== "string") {
      throw new ModelCallError(
        "openai transport returned a non-string completion",
        { provider: this.id, model: req.model, textType: typeof response.text },
      );
    }

    return {
      provider: this.id,
      model: req.model,
      text: response.text,
      usage: extractOpenAiUsage(response, requestText),
      raw: response.raw,
    };
  }
}
