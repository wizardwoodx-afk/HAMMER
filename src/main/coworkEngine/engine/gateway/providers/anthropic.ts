// Anthropic provider adapter — Claude families over the "anthropic" transport.
/**
 * Anthropic provider adapter (transport id `"anthropic"`).
 *
 * Same {@link ProviderAdapter} shape as the ZAI adapter, with Anthropic API
 * conventions:
 *
 * 1. **Message shaping.** The system message STAYS role `"system"` as the
 *    FIRST message — our `HttpTransport` implementation in the shell maps it
 *    to the top-level Anthropic `system` parameter (the raw Messages API has
 *    no system role inside `messages`). Mid-conversation system messages are
 *    hoisted to the front and joined with blank lines, order-preserving.
 * 2. **JSON mode.** No general-purpose JSON-constrained mode on this
 *    transport; `jsonMode` is implemented by appending the strict-JSON
 *    instruction (from `structured.ts`) to the last user message.
 * 3. **Usage extraction.** Anthropic-style `raw.usage`
 *    `{input_tokens, output_tokens}`; cached tokens from
 *    `cache_read_input_tokens` (tokens SERVED from the prompt cache).
 *    `cache_creation_input_tokens` (cache writes) are billed as uncached
 *    input in our accounting convention — conservative, documented.
 * 4. **Cost.** Computed by the gateway from the `CostModel` by model-name
 *    family (sonnet/opus/haiku classes — see `../types`).
 *
 * `ready()` is honest: false until the shell registers an `"anthropic"`
 * transport with a usable credential; the gateway then skips this provider
 * in routing attempts instead of failing calls.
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
export const ANTHROPIC_TRANSPORT_ID = "anthropic";

/** Canonical Anthropic family model (overridable via the routing table). */
export const ANTHROPIC_DEFAULT_MODEL = "claude-sonnet-4-5";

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

/** Dig `raw.usage` out of an arbitrary raw payload (Anthropic shape). */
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
 * when the conversation does not end with one). Mirrors the ZAI adapter so
 * structured-output behavior is identical across providers.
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
 * Shape gateway messages into the Anthropic transport's message list.
 *
 * The system message stays role `"system"` FIRST — the shell's transport
 * maps it to the top-level `system` parameter of the Messages API (Anthropic
 * has no system role inside `messages`). All system messages are hoisted to
 * the front in original order and joined with blank lines; user/assistant
 * messages pass through verbatim.
 *
 * @param messages - gateway-level chat messages
 * @param jsonInstruction - strict-JSON instruction to append (optional)
 * @returns the transport-ready message list (never empty)
 */
export function toAnthropicMessageList(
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
 * Extract usage from an Anthropic transport response.
 *
 * Priority (documented fallback chain):
 * 1. Transport-normalized `response.usage` with both token counts present.
 * 2. Anthropic-style `raw.usage.{input_tokens, output_tokens}`, plus
 *    `cache_read_input_tokens` (served-from-cache) and
 *    `cache_creation_input_tokens` (cache writes — counted as UNCACHED input
 *    in our accounting convention: conservative for budget enforcement).
 * 3. `estimateTokens` over request/response text (documented fallback).
 *
 * @param response - the transport response
 * @param requestText - full request text (for the estimation fallback)
 * @returns usage with provenance marker
 */
export function extractAnthropicUsage(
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

  // 2. Anthropic-style raw usage.
  const usage = rawUsage(response.raw);
  if (usage) {
    const input = finiteNumber(usage.input_tokens);
    const output = finiteNumber(usage.output_tokens);
    if (input !== undefined && output !== undefined) {
      const cacheRead = finiteNumber(usage.cache_read_input_tokens);
      return {
        inputTokens: input,
        outputTokens: output,
        cachedInputTokens: cacheRead,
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
export const ANTHROPIC_USAGE_FIELDS: readonly string[] = [
    "usage (transport-normalized inputTokens/outputTokens)",
    'raw.usage.input_tokens',
    'raw.usage.output_tokens',
    "raw.usage.cache_read_input_tokens",
    "(fallback) estimateTokens over request/response text",
];

/**
 * Human-facing wire-format description for the settings UI's provider
 * details panel: how messages are shaped, how JSON mode is implemented,
 * where usage numbers come from.
 */
export function describeAnthropicWireFormat(): string {
  return [
    "Anthropic Messages API conventions (via our shell transport):",
    "- the system message STAYS role 'system' as the FIRST message; the shell transport maps it to the top-level system parameter",
    "- user/assistant messages pass through verbatim",
    "- jsonMode: no native mode on this transport — a strict-JSON instruction line is appended to the last user message",
    "- maxTokens/temperature pass through to the transport",
    "- usage: Anthropic-style raw.usage {input_tokens, output_tokens} when reported; estimateTokens fallback otherwise",
    "- cachedInputTokens: raw.usage.cache_read_input_tokens (cache writes are billed as uncached input — conservative accounting)",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// The adapter
// ---------------------------------------------------------------------------

/**
 * Anthropic provider adapter over the transport registered as `"anthropic"`.
 * Holds only the transport map — readiness is delegated to the transport.
 */
export class AnthropicProvider implements ProviderAdapter {
  readonly id = ANTHROPIC_TRANSPORT_ID;
  readonly kind = "anthropic" as const;
  readonly label = "Anthropic (Claude)";
  readonly defaultModel = ANTHROPIC_DEFAULT_MODEL;
  /** Whether the transport's jsonMode flag triggers native JSON-constrained output. */
  readonly supportsNativeJsonMode = false;

  private readonly transports: Map<string, LlmTransport>;

  constructor(transports: Map<string, LlmTransport>) {
    this.transports = transports;
  }

  /** True when an Anthropic transport is registered AND reports ready. */
  ready(): boolean {
    const transport = this.transports.get(ANTHROPIC_TRANSPORT_ID);
    if (!transport) return false;
    try {
      return transport.ready();
    } catch {
      // A throwing readiness probe means not ready — never fatal.
      return false;
    }
  }

  /** Static provider row for UIs that render before a Gateway exists. */
  info(): { id: string; kind: "anthropic"; label: string; enabled: true; ready: boolean } {
    return { id: this.id, kind: this.kind, label: this.label, enabled: true, ready: this.ready() };
  }

  /**
   * Execute one attempt through the Anthropic transport.
   *
   * @param req - adapter request (messages, JSON contract, sampling params)
   * @param transport - the resolved Anthropic transport
   * @returns the attempt (text + extracted usage + raw payload)
   * @throws {ValidationError} when the request is malformed
   * @throws {ModelCallError} wrapping transport failures (retryable by policy)
   */
  async complete(req: AdapterRequest, transport: LlmTransport): Promise<ProviderAttempt> {
    if (req.messages.length === 0) {
      throw new ValidationError(
        'gateway.empty_messages',
        "Anthropic call requires at least one message",
        { provider: this.id, task: req.task },
      );
    }

    const requestText = req.messages.map((m) => m.content).join("\n");
    const messages = toAnthropicMessageList(
      req.messages,
      req.jsonMode ? req.jsonInstruction : undefined,
    );

    let response: LlmTransportResponse;
    try {
      // GatewayTransportRequest extends LlmTransportRequest with gateway
      // bookkeeping fields (idempotencyKey) — transports may ignore them.
      const transportRequest: GatewayTransportRequest = {
        messages,
        // Anthropic has no native JSON mode on this transport — the
        // appended instruction line carries the contract.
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
        `anthropic transport call failed: ${error instanceof Error ? error.message : String(error)}`,
        { provider: this.id, model: req.model, task: req.task },
        error,
      );
    }

    if (typeof response.text !== "string") {
      throw new ModelCallError(
        "anthropic transport returned a non-string completion",
        { provider: this.id, model: req.model, textType: typeof response.text },
      );
    }

    return {
      provider: this.id,
      model: req.model,
      text: response.text,
      usage: extractAnthropicUsage(response, requestText),
      raw: response.raw,
    };
  }
}
