// Google provider adapter — Gemini families over the "google" transport.
/**
 * Google provider adapter (transport id `"google"`).
 *
 * Google Gemini API conventions — the notable difference from the other
 * OpenAI-compatible providers is usage naming: Gemini reports
 * `usage_metadata {prompt_token_count, candidates_token_count,
 * cached_content_token_count}` instead of `usage {prompt_tokens,
 * completion_tokens}`.
 *
 * 1. **Message shaping.** System stays role `"system"` FIRST (the shell's
 *    transport maps it to Gemini's `system_instruction` parameter); hoisted
 *    and order-preserving like every adapter.
 * 2. **JSON mode.** Gemini supports `responseMimeType: application/json`,
 *    which the transport exposes as the `jsonMode` flag — set AND the
 *    strict-JSON instruction from `structured.ts` is appended (valid JSON ≠
 *    the right shape).
 * 3. **Usage extraction.** Gemini-style `raw.usage_metadata` fields with a
 *    documented `estimateTokens` fallback; `cached_content_token_count` is
 *    the cached-input share (implicit caching on Gemini).
 *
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
export const GOOGLE_TRANSPORT_ID = "google";

/** Canonical Google family model (overridable via the routing table). */
export const GOOGLE_DEFAULT_MODEL = "gemini-2.5-pro";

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

/** Dig `raw.usage_metadata` out of an arbitrary raw payload (Gemini shape). */
function rawUsageMetadata(raw: unknown): Record<string, unknown> | undefined {
  const root = asRecord(raw);
  if (!root) return undefined;
  return asRecord(root.usage_metadata) ?? asRecord(asRecord(root.response)?.usage_metadata);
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
 * Shape gateway messages into the Google transport's message list.
 *
 * System messages stay role `"system"` and are hoisted to the front in
 * original order (the transport maps the first one to Gemini's
 * `system_instruction`); user/assistant messages pass through verbatim.
 *
 * @param messages - gateway-level chat messages
 * @param jsonInstruction - strict-JSON instruction to append (optional)
 * @returns the transport-ready message list (never empty)
 */
export function toGoogleMessageList(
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
 * Extract usage from a Google Gemini transport response.
 *
 * Priority (documented fallback chain):
 * 1. Transport-normalized `response.usage` with both token counts present.
 * 2. Gemini-style `raw.usage_metadata.{prompt_token_count,
 *    candidates_token_count, cached_content_token_count}` (also probed one
 *    level down inside `raw.response` — the SDK sometimes nests there).
 * 3. `estimateTokens` over request/response text (documented fallback).
 *
 * @param response - the transport response
 * @param requestText - full request text (for the estimation fallback)
 * @returns usage with provenance marker
 */
export function extractGoogleUsage(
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

  // 2. Gemini-style raw usage_metadata.
  const meta = rawUsageMetadata(response.raw);
  if (meta) {
    const prompt = finiteNumber(meta.prompt_token_count);
    const candidates = finiteNumber(meta.candidates_token_count);
    if (prompt !== undefined && candidates !== undefined) {
      const cached = finiteNumber(meta.cached_content_token_count);
      return {
        inputTokens: prompt,
        outputTokens: candidates,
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
export const GOOGLE_USAGE_FIELDS: readonly string[] = [
    "usage (transport-normalized inputTokens/outputTokens)",
    "raw.usage_metadata.prompt_token_count",
    "raw.usage_metadata.candidates_token_count",
    "raw.usage_metadata.cached_content_token_count",
    "(fallback) estimateTokens over request/response text",
];

/**
 * Human-facing wire-format description for the settings UI's provider
 * details panel: how messages are shaped, how JSON mode is implemented,
 * where usage numbers come from.
 */
export function describeGoogleWireFormat(): string {
  return [
    "Google Gemini conventions:",
    "- the system message STAYS role 'system' as the FIRST message; the shell transport maps it to the system_instruction parameter",
    "- user/assistant messages pass through verbatim",
    "- jsonMode: native responseMimeType application/json via the transport flag, PLUS the strict-JSON instruction for the shape contract",
    "- maxTokens/temperature pass through to the transport",
    "- usage: raw.usage_metadata {prompt_token_count, candidates_token_count} when reported; estimateTokens fallback otherwise",
    "- cachedInputTokens: raw.usage_metadata.cached_content_token_count (implicit caching)",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// The adapter
// ---------------------------------------------------------------------------

/**
 * Google provider adapter over the transport registered as `"google"`.
 * Holds only the transport map — readiness is delegated to the transport.
 */
export class GoogleProvider implements ProviderAdapter {
  readonly id = GOOGLE_TRANSPORT_ID;
  readonly kind = "google" as const;
  readonly label = "Google (Gemini)";
  readonly defaultModel = GOOGLE_DEFAULT_MODEL;
  /** Whether the transport's jsonMode flag triggers native JSON-constrained output. */
  readonly supportsNativeJsonMode = true;

  private readonly transports: Map<string, LlmTransport>;

  constructor(transports: Map<string, LlmTransport>) {
    this.transports = transports;
  }

  /** True when a Google transport is registered AND reports ready. */
  ready(): boolean {
    const transport = this.transports.get(GOOGLE_TRANSPORT_ID);
    if (!transport) return false;
    try {
      return transport.ready();
    } catch {
      // A throwing readiness probe means not ready — never fatal.
      return false;
    }
  }

  /** Static provider row for UIs that render before a Gateway exists. */
  info(): { id: string; kind: "google"; label: string; enabled: true; ready: boolean } {
    return { id: this.id, kind: this.kind, label: this.label, enabled: true, ready: this.ready() };
  }

  /**
   * Execute one attempt through the Google transport.
   *
   * @param req - adapter request (messages, JSON contract, sampling params)
   * @param transport - the resolved Google transport
   * @returns the attempt (text + extracted usage + raw payload)
   * @throws {ValidationError} when the request is malformed
   * @throws {ModelCallError} wrapping transport failures (retryable by policy)
   */
  async complete(req: AdapterRequest, transport: LlmTransport): Promise<ProviderAttempt> {
    if (req.messages.length === 0) {
      throw new ValidationError(
        'gateway.empty_messages',
        "Google call requires at least one message",
        { provider: this.id, task: req.task },
      );
    }

    const requestText = req.messages.map((m) => m.content).join("\n");
    const messages = toGoogleMessageList(
      req.messages,
      req.jsonMode ? req.jsonInstruction : undefined,
    );

    let response: LlmTransportResponse;
    try {
      // GatewayTransportRequest extends LlmTransportRequest with gateway
      // bookkeeping fields (idempotencyKey) — transports may ignore them.
      const transportRequest: GatewayTransportRequest = {
        messages,
        // Gemini supports responseMimeType application/json via this flag.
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
        `google transport call failed: ${error instanceof Error ? error.message : String(error)}`,
        { provider: this.id, model: req.model, task: req.task },
        error,
      );
    }

    if (typeof response.text !== "string") {
      throw new ModelCallError(
        "google transport returned a non-string completion",
        { provider: this.id, model: req.model, textType: typeof response.text },
      );
    }

    return {
      provider: this.id,
      model: req.model,
      text: response.text,
      usage: extractGoogleUsage(response, requestText),
      raw: response.raw,
    };
  }
}
