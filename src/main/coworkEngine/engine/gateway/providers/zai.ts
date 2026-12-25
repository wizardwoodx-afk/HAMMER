// ZAI provider adapter.
/**
 * ZAI provider adapter (transport id `"zai"`).
 *
 * The transport is implemented by the application shell; the engine NEVER
 * imports a provider SDK (CONVENTIONS §1).
 *
 * Adapter responsibilities (see `ProviderAdapter` in `../types`):
 *
 * 1. **Message shaping.** The platform transport does not accept a
 *    `"system"` role: system instructions are mapped to the FIRST message
 *    with role `"assistant"`. Content is preserved VERBATIM — see the SAFETY
 *    note on {@link toZaiMessageList}.
 * 2. **JSON mode.** The platform has no native JSON-constrained output, so
 *    `jsonMode` is implemented by appending a strict-JSON instruction line
 *    into the last user message (built by `structured.ts`).
 * 3. **Usage extraction.** OpenAI-style `raw.usage.prompt_tokens` /
 *    `completion_tokens` when the platform reports them; a documented
 *    `estimateTokens` fallback on inputs/outputs otherwise.
 *    `cachedInputTokens` is left UNREPORTED (undefined) when the platform
 *    does not report it — the gateway's cache accounting (`cache.ts`)
 *    supplies the prefix-stability estimate (Spec §5.5 U5).
 */

import type { ChatMessage } from "../../shared/gateway";
import { ValidationError } from "../../shared/errors";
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
import { ModelCallError } from "../../shared/errors";

/** Transport id this adapter binds to. */
export const ZAI_TRANSPORT_ID = "zai";

/** Canonical ZAI family model (overridable via the routing table). */
export const ZAI_DEFAULT_MODEL = "glm-4.7";

// ---------------------------------------------------------------------------
// Raw payload narrowing helpers
// ---------------------------------------------------------------------------

/**
 * Narrow an unknown value to a plain record (no arrays, no null).
 *
 * SAFETY: this is the documented parse boundary for raw provider payloads —
 * transports hand us `unknown`, and every field read below re-narrows.
 */
function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

/** Finite number or undefined — provider payloads lie (NaN, strings, null). */
function finiteNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return value;
  }
  return undefined;
}

/** Dig `raw.usage` out of an arbitrary raw payload (OpenAI-style chat shape). */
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
 *
 * The instruction is a SEPARATE trailing line: prompt-prefix stability is
 * preserved because the stable part of the conversation is untouched — the
 * appended line lands in the per-turn tail (Spec §5.5 stable-prefix rule).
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
 * Shape gateway messages into the ZAI transport's message list.
 *
 * SAFETY NOTE (platform convention): the ZAI transport rejects the
 * `"system"` role, so system instructions are mapped to the FIRST message
 * with role `"assistant"`. Consequences, deliberately accepted:
 *
 * - Content is NEVER rewritten, merged with user content, or truncated —
 *   the model still sees the verbatim instruction text.
 * - All system messages (any position) are hoisted to the front in their
 *   original order and joined with blank lines, so a mid-conversation
 *   system reminder cannot masquerade as a fresh leading instruction.
 * - Because the payload rides an assistant turn, prompt-injection surface
 *   is unchanged (the platform applies its own server-side filtering); the
 *   gateway still routes all persisted text through governance redaction
 *   before it ever reaches storage.
 *
 * @param messages - gateway-level chat messages
 * @param jsonInstruction - strict-JSON instruction to append (optional)
 * @returns the transport-ready message list (never empty)
 */
export function toZaiMessageList(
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
    out = [{ role: "assistant", content: systemParts.join("\n\n") }, ...rest];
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
 * Extract usage from a ZAI transport response.
 *
 * Priority (documented fallback chain):
 * 1. Transport-normalized `response.usage` with both token counts present.
 * 2. OpenAI-style `raw.usage.{prompt_tokens, completion_tokens}` (the ZAI
 *    platform exposes OpenAI-compatible fields), including
 *    `prompt_tokens_details.cached_tokens` when present.
 * 3. `estimateTokens` over the request text and the response text — the
 *    documented fallback that keeps budget accounting working when the
 *    platform reports nothing (±20% is acceptable for budgeting, Spec §4.1).
 *
 * `cachedInputTokens` is 0 when unreported; the gateway's cache accounting
 * (`cache.ts`) supplies the prefix-stability estimate instead.
 *
 * @param response - the transport response
 * @param requestText - the full request text (for the estimation fallback)
 * @returns usage with provenance marker
 */
export function extractZaiUsage(
  response: LlmTransportResponse,
  requestText: string,
): ProviderUsage {
  // 1. Transport-normalized usage (the shell's transport may already parse).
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

  // 2. OpenAI-style raw usage from the platform payload.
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

// ---------------------------------------------------------------------------
// The adapter
// ---------------------------------------------------------------------------

/** Usage fields this adapter reads, in priority order (diagnostics/UI). */
export const ZAI_USAGE_FIELDS: readonly string[] = [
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
export function describeZaiWireFormat(): string {
  return [
    "ZAI platform conventions:",
    '- system messages map to the FIRST message with role "assistant" (the platform rejects the system role; content is preserved verbatim)',
    "- user/assistant messages pass through verbatim",
    "- jsonMode: no native support — a strict-JSON instruction line is appended to the last user message",
    "- maxTokens/temperature pass through to the transport",
    "- usage: OpenAI-style raw.usage fields when reported; estimateTokens fallback otherwise",
    "- cachedInputTokens: unreported by the platform — estimated from prefix stability (cache.ts)",
  ].join("\n");
}

/**
 * ZAI provider adapter over the transport registered as `"zai"`.
 *
 * The adapter holds no credentials and no HTTP client — only a reference to
 * the transport map, so `ready()` is honest by construction: false until the
 * shell registers a transport, true only when the transport itself reports
 * readiness (credential present, network allowed, etc.).
 */
export class ZaiProvider implements ProviderAdapter {
  readonly id = ZAI_TRANSPORT_ID;
  readonly kind = "zai" as const;
  readonly label = "ZAI (bundled deployment)";
  readonly defaultModel = ZAI_DEFAULT_MODEL;
  /** The ZAI platform has no native JSON mode (instruction-based). */
  readonly supportsNativeJsonMode = false;

  private readonly transports: Map<string, LlmTransport>;

  constructor(transports: Map<string, LlmTransport>) {
    this.transports = transports;
  }

  /** True when a ZAI transport is registered AND reports ready. */
  ready(): boolean {
    const transport = this.transports.get(ZAI_TRANSPORT_ID);
    if (!transport) return false;
    try {
      return transport.ready();
    } catch {
      // A transport whose readiness probe throws is treated as not ready —
      // readiness must never take the gateway down.
      return false;
    }
  }

  /** Static provider row for UIs that render before a Gateway exists. */
  info(): { id: string; kind: "zai"; label: string; enabled: true; ready: boolean } {
    return { id: this.id, kind: this.kind, label: this.label, enabled: true, ready: this.ready() };
  }

  /**
   * Execute one attempt through the ZAI transport.
   *
   * @param req - adapter request (messages, JSON contract, sampling params)
   * @param transport - the resolved ZAI transport
   * @returns the attempt (text + extracted usage + raw payload)
   * @throws {ValidationError} when the request is malformed (empty messages)
   * @throws {ModelCallError} wrapping transport failures (retryable by policy)
   */
  async complete(req: AdapterRequest, transport: LlmTransport): Promise<ProviderAttempt> {
    if (req.messages.length === 0) {
      throw new ValidationError("gateway.empty_messages", "ZAI call requires at least one message", {
        provider: this.id,
        task: req.task,
      });
    }

    const requestText = req.messages.map((m) => m.content).join("\n");
    const messages = toZaiMessageList(
      req.messages,
      req.jsonMode ? req.jsonInstruction : undefined,
    );

    let response: LlmTransportResponse;
    try {
      // GatewayTransportRequest extends LlmTransportRequest with gateway
      // bookkeeping fields (idempotencyKey) — transports may ignore them.
      const transportRequest: GatewayTransportRequest = {
        messages,
        // The ZAI platform has no native JSON mode — the instruction line
        // carries the contract; the transport flag stays unset (gated on
        // supportsNativeJsonMode, which is false for this family).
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
      // Wrap with provider context; the original message survives verbatim
      // so the retry policy's error-shape matching keeps working.
      throw new ModelCallError(
        `zai transport call failed: ${error instanceof Error ? error.message : String(error)}`,
        { provider: this.id, model: req.model, task: req.task },
        error,
      );
    }

    if (typeof response.text !== "string") {
      throw new ModelCallError(
        "zai transport returned a non-string completion",
        { provider: this.id, model: req.model, textType: typeof response.text },
      );
    }

    return {
      provider: this.id,
      model: req.model,
      text: response.text,
      usage: extractZaiUsage(response, requestText),
      raw: response.raw,
    };
  }
}
