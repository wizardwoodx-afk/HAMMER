/**
 * SelfImpulse OS — model/openai-driver
 *
 * One driver for ANY OpenAI-compatible chat endpoint (OpenAI itself, local
 * gateways, proxy servers): plain `fetch`, no provider SDK. Production
 * reads the endpoint from SELFIMPULSE_OS_MODEL_URL / SELFIMPULSE_OS_MODEL_KEY;
 * tests inject `fetchImpl` so no network is ever touched.
 *
 * Resilience follows the house pattern (see src/lib/engine/model/zai-adapter):
 *   - timeouts per attempt via AbortController (default 60s);
 *   - transient failures (429 / 5xx / network faults / timeouts) retried
 *     twice with 1s / 3s backoff — a rate-limit blip must never degrade
 *     a task;
 *   - a circuit breaker: three consecutive failed CALLS open a 60s
 *     cooldown so the failure chain degrades to the sim engine quickly
 *     instead of hammering a dead endpoint;
 *   - non-retryable 4xx answers fail fast as OsError("model_unavailable").
 *
 * Tool calls are mapped both ways (spec -> tools[], tool_calls -> parsed
 * calls); malformed call arguments are dropped with an honest note in the
 * text — never a crash mid-loop.
 */

import { z } from "zod";
import { osId } from "@/main/os/kernel/ids";
import { OsError } from "@/main/os/kernel/errors";
import { CostLedgerImpl } from "./budget";
import type {
  ModelChatMessage,
  ModelDriver,
  ModelRequest,
  ModelResponse,
  ModelToolCall,
  ModelToolSpec,
} from "./types";

/* ------------------------------------------------------------------ */
/* Options                                                             */
/* ------------------------------------------------------------------ */

/** Minimal fetch shape the driver needs (tests inject a mock). */
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** Constructor options; production defaults come from the environment. */
export interface OpenAiDriverOpts {
  /** Endpoint root, e.g. https://api.example.com/v1 (env: SELFIMPULSE_OS_MODEL_URL). */
  baseUrl?: string;
  /** Bearer key (env: SELFIMPULSE_OS_MODEL_KEY). */
  apiKey?: string;
  /** Model tag sent as `model` (default: "gpt-4o-mini-style"). */
  modelTag?: string;
  /** Per-attempt timeout, ms (default 60_000). */
  timeoutMs?: number;
  /** Injectable transport — tests pass a mock; production uses global fetch. */
  fetchImpl?: FetchLike;
}

const DEFAULT_MODEL_TAG = "gpt-4o-mini-style";
const DEFAULT_TIMEOUT_MS = 60_000;

/** Validated subset of the constructor options (zod v4, defaults applied). */
const OpenAiDriverOptsSchema = z.object({
  baseUrl: z.string().optional(),
  apiKey: z.string().optional(),
  modelTag: z.string().min(1).default(DEFAULT_MODEL_TAG),
  timeoutMs: z.number().int().positive().max(600_000).default(DEFAULT_TIMEOUT_MS),
});

/** Total attempts per call: the initial one plus two retries. */
const MAX_ATTEMPTS = 3;
/** Backoff before retry 1 and retry 2 (deterministic; no jitter on purpose). */
const RETRY_BACKOFF_MS: readonly number[] = [1_000, 3_000];

/** Circuit breaker: 3 consecutive failed calls -> 60s cooldown. */
const BREAKER_THRESHOLD = 3;
const BREAKER_COOLDOWN_MS = 60_000;

/* ------------------------------------------------------------------ */
/* Wire shapes (internal; Response payloads stay loosely typed)         */
/* ------------------------------------------------------------------ */

/** One chat message as the endpoint expects it. */
interface WireMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_call_id?: string;
}

/** OpenAI function-tool descriptor. */
interface WireTool {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

/** Request body for /chat/completions (stream flag optional). */
interface WireBody {
  model: string;
  messages: WireMessage[];
  stream?: boolean;
  tools?: WireTool[];
  tool_choice?: "auto";
}

/** A tool-call fragment accumulated while streaming. */
interface StreamedToolCall {
  id?: string;
  name?: string;
  args: string;
}

/**
 * Zod view of the completion payload we consume. Deliberately wide: every
 * interesting field optional/nullable so partial-but-usable bodies parse;
 * bodies that fail even this shape are refused (not retried — the endpoint
 * answered nonsense).
 */
const WireResponseSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z
          .object({
            content: z.string().nullable().optional(),
            tool_calls: z
              .array(
                z.object({
                  id: z.string().optional(),
                  function: z
                    .object({
                      name: z.string().min(1),
                      arguments: z.string().optional(),
                    })
                    .optional(),
                })
              )
              .optional(),
          })
          .optional(),
      })
      .optional()
    )
    .optional(),
});

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

/** Plain setTimeout-based delay used between retry attempts. */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Strip a trailing slash so `${baseUrl}/chat/completions` is well formed. */
function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

/**
 * Parse one tool call's arguments. Returns null when the JSON is invalid
 * or not an object; a human-readable note is pushed to `notes` either way
 * so the response text can explain the dropped call (never silently).
 */
function parseToolArgs(raw: string, toolName: string, notes: string[]): Record<string, unknown> | null {
  const source = raw.trim().length > 0 ? raw : "{}";
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    notes.push(`dropped tool call "${toolName}": arguments were not valid JSON`);
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    notes.push(`dropped tool call "${toolName}": arguments were not a JSON object`);
    return null;
  }
  return value as Record<string, unknown>;
}

/** Append the collected notes to the text (or stand in for absent text). */
function textWithNotes(text: string | null, notes: readonly string[]): string | null {
  if (notes.length === 0) return text;
  const note = `[model layer: ${notes.join("; ")}]`;
  return text === null ? note : `${text}\n\n${note}`;
}

/** Estimated output size: text plus serialised tool calls. */
function outputChars(text: string | null, toolCalls: readonly ModelToolCall[]): number {
  let total = text === null ? 0 : text.length;
  for (const call of toolCalls) {
    total += call.name.length + call.id.length + JSON.stringify(call.args).length;
  }
  return total;
}

/** Build the ModelResponse envelope shared by complete() and stream(). */
function envelope(
  text: string | null,
  toolCalls: readonly ModelToolCall[],
  modelTag: string,
  latencyMs: number
): ModelResponse {
  return {
    text,
    toolCalls,
    provider: "openai",
    model: modelTag,
    latencyMs,
    costUnits: CostLedgerImpl.estimateCostUnits("openai", outputChars(text, toolCalls)),
    degraded: false,
  };
}

/** Extract `choices[0].delta` from one SSE data payload, loosely. */
function extractDelta(value: unknown): { content?: unknown; tool_calls?: unknown } | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const choices = (value as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) return undefined;
  const delta = (choices[0] as { delta?: unknown } | undefined)?.delta;
  if (typeof delta !== "object" || delta === null) return undefined;
  return delta as { content?: unknown; tool_calls?: unknown };
}

/* ------------------------------------------------------------------ */
/* Driver                                                              */
/* ------------------------------------------------------------------ */

/** Runtime health snapshot (observability; mirrors the zai adapter). */
export interface OpenAiDriverHealth {
  provider: string;
  model: string;
  available: boolean;
  consecutiveFailures: number;
  breakerOpenUntil: number;
  lastError: string | null;
}

/**
 * OpenAiCompatibleDriver — ModelDriver over any OpenAI-compatible
 * /chat/completions endpoint.
 */
export class OpenAiCompatibleDriver implements ModelDriver {
  readonly id = "openai";
  readonly modelTag: string;

  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: FetchLike;

  private consecutiveFailures = 0;
  private breakerOpenUntil = 0;
  private lastError: string | null = null;

  constructor(opts: OpenAiDriverOpts = {}) {
    const parsed = OpenAiDriverOptsSchema.parse(opts);
    const envUrl = process.env.SELFIMPULSE_OS_MODEL_URL;
    const envKey = process.env.SELFIMPULSE_OS_MODEL_KEY;
    // Explicit opts win over env; empty string stays empty (hermetic tests).
    this.baseUrl = normalizeBaseUrl(parsed.baseUrl ?? envUrl ?? "");
    this.apiKey = (parsed.apiKey ?? envKey ?? "").trim();
    this.modelTag = parsed.modelTag;
    this.timeoutMs = parsed.timeoutMs;
    this.fetchImpl = opts.fetchImpl ?? ((url: string, init?: RequestInit) => fetch(url, init));
  }

  /** True when base URL + key are configured and the breaker is closed. */
  available(): boolean {
    return this.baseUrl.length > 0 && this.apiKey.length > 0 && Date.now() >= this.breakerOpenUntil;
  }

  /** Health snapshot for status endpoints and tests. */
  health(): OpenAiDriverHealth {
    return {
      provider: this.id,
      model: this.modelTag,
      available: this.available(),
      consecutiveFailures: this.consecutiveFailures,
      breakerOpenUntil: this.breakerOpenUntil,
      lastError: this.lastError,
    };
  }

  /**
   * One completion: map the request to OpenAI wire format, POST with
   * retries/timeout, parse content + tool_calls. Malformed tool arguments
   * are dropped with a note in the text; non-retryable 4xx surfaces as
   * OsError("model_unavailable", retryable: false); exhausted retries as
   * OsError("model_unavailable", retryable: true).
   */
  async complete(request: ModelRequest): Promise<ModelResponse> {
    this.assertUsable();
    const startedAt = Date.now();
    try {
      const response = await this.postWithRetries(this.toWire(request, false));
      const payload = await this.readJson(response);
      const result = this.parseCompletion(payload, startedAt);
      this.recordSuccess();
      return result;
    } catch (err) {
      this.recordFailure(err);
      throw err;
    }
  }

  /**
   * Streamed completion. Sends `stream: true` and consumes the SSE body
   * (data-line deltas, [DONE] terminator), calling onDelta per content
   * chunk and returning the full ModelResponse. When the server IGNORES
   * the stream flag (plain JSON answer, or SSE with nothing parseable)
   * the driver transparently falls back to complete() — the caller always
   * gets a full response. Mid-stream transport failures are NOT retried:
   * deltas already delivered cannot be retracted (documented honest limit).
   */
  async stream(request: ModelRequest, onDelta: (delta: string) => void): Promise<ModelResponse> {
    this.assertUsable();
    let response: Response;
    try {
      response = await this.postWithRetries(this.toWire(request, true));
    } catch (err) {
      this.recordFailure(err);
      throw err;
    }
    if (!this.isEventStream(response)) {
      // Endpoint answered JSON: flag ignored — resolve via a plain call.
      this.recordSuccess();
      return this.complete(request);
    }
    try {
      const streamed = await this.consumeSse(response, Date.now(), onDelta);
      if (streamed === null) {
        // Labelled text/event-stream but no parseable data lines — treat
        // it as an ignored stream flag and resolve via complete().
        this.recordSuccess();
        return this.complete(request);
      }
      this.recordSuccess();
      return streamed;
    } catch (err) {
      this.recordFailure(err);
      throw err;
    }
  }

  /* ---------------------------------------------------------------- */
  /* Internals                                                          */
  /* ---------------------------------------------------------------- */

  /** Throws fast when unconfigured or while the breaker is open. */
  private assertUsable(): void {
    if (this.baseUrl.length === 0 || this.apiKey.length === 0) {
      throw new OsError(
        "model_unavailable",
        "openai driver is not configured (missing SELFIMPULSE_OS_MODEL_URL / SELFIMPULSE_OS_MODEL_KEY)",
        { retryable: false }
      );
    }
    if (Date.now() < this.breakerOpenUntil) {
      const seconds = Math.ceil((this.breakerOpenUntil - Date.now()) / 1000);
      throw new OsError(
        "model_unavailable",
        `openai driver circuit open for another ${seconds}s (last error: ${this.lastError ?? "unknown"})`,
        { retryable: false, detail: { cooldownSeconds: seconds } }
      );
    }
  }

  /** Map a ModelRequest into the endpoint's wire body. */
  private toWire(request: ModelRequest, stream: boolean): WireBody {
    const messages: WireMessage[] = [{ role: "system", content: request.system }];
    for (const message of request.messages) {
      messages.push(this.toWireMessage(message));
    }
    const body: WireBody = { model: this.modelTag, messages };
    if (stream) body.stream = true;
    if (request.tools.length > 0) {
      body.tools = request.tools.map((spec) => this.toWireTool(spec));
      body.tool_choice = "auto";
    }
    return body;
  }

  /** Map one chat message; tool results carry tool_call_id. */
  private toWireMessage(message: ModelChatMessage): WireMessage {
    if (message.role === "tool") {
      return {
        role: "tool",
        content: message.content,
        tool_call_id: message.toolCallId ?? message.toolName ?? "",
      };
    }
    return { role: message.role, content: message.content };
  }

  /** Map one tool spec into the OpenAI function-tool descriptor. */
  private toWireTool(spec: ModelToolSpec): WireTool {
    return {
      type: "function",
      function: {
        name: spec.name,
        description: spec.description,
        parameters: spec.parameters,
      },
    };
  }

  /** Full endpoint URL for /chat/completions. */
  private endpointUrl(): string {
    return `${this.baseUrl}/chat/completions`;
  }

  /** One POST with an AbortController-bounded timeout. */
  private async post(body: WireBody): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await this.fetchImpl(this.endpointUrl(), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * POST with retry policy: transient statuses (429, 5xx) and network
   * faults / timeouts retry (1s, 3s backoff); other statuses fail fast.
   * Only OsError leaves this method.
   */
  private async postWithRetries(body: WireBody): Promise<Response> {
    let lastTransient: OsError | null = null;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 0) await delay(RETRY_BACKOFF_MS[attempt - 1]);
      let response: Response;
      try {
        response = await this.post(body);
      } catch (err) {
        // Network fault or abort-timeout: transient, retry.
        const message = err instanceof Error ? err.message : String(err);
        lastTransient = new OsError("model_unavailable", `openai request failed: ${message}`, {
          retryable: true,
        });
        continue;
      }
      if (response.ok) return response;
      const status = response.status;
      if (status === 429 || status >= 500) {
        lastTransient = new OsError(
          "model_unavailable",
          `openai endpoint transient failure (HTTP ${status})`,
          { detail: { status }, retryable: true }
        );
        continue;
      }
      throw new OsError("model_unavailable", `openai endpoint refused the request (HTTP ${status})`, {
        detail: { status },
        retryable: false,
      });
    }
    throw new OsError(
      "model_unavailable",
      `openai endpoint failed after ${MAX_ATTEMPTS} attempts: ${lastTransient?.message ?? "unknown transient failure"}`,
      { retryable: true }
    );
  }

  /** Read the JSON body; a non-JSON 2xx body is refused (not retried). */
  private async readJson(response: Response): Promise<unknown> {
    try {
      return await response.json();
    } catch {
      throw new OsError("model_unavailable", "openai endpoint returned a non-JSON body", {
        retryable: false,
      });
    }
  }

  /** Parse a validated completion payload into a ModelResponse. */
  private parseCompletion(payload: unknown, startedAt: number): ModelResponse {
    const parsed = WireResponseSchema.safeParse(payload);
    if (!parsed.success) {
      throw new OsError(
        "model_unavailable",
        "openai endpoint returned an unparseable completion payload",
        { detail: { issues: parsed.error.issues.length }, retryable: false }
      );
    }
    const message = parsed.data.choices?.[0]?.message;
    const notes: string[] = [];
    const toolCalls: ModelToolCall[] = [];
    for (const call of message?.tool_calls ?? []) {
      const name = call.function?.name;
      if (!name) continue; // entry without a usable function name
      const args = parseToolArgs(call.function?.arguments ?? "", name, notes);
      if (args === null) continue; // dropped, noted above
      toolCalls.push({ id: call.id ?? osId("call"), name, args });
    }
    const text = textWithNotes(message?.content ?? null, notes);
    return envelope(text, toolCalls, this.modelTag, Date.now() - startedAt);
  }

  /** True when the response declares an SSE body. */
  private isEventStream(response: Response): boolean {
    return (response.headers.get("content-type") ?? "").includes("text/event-stream");
  }

  /**
   * Consume an SSE body: buffer chunks, split lines, handle `data:`
   * payloads, accumulate content deltas (emitting onDelta) and streamed
   * tool-call fragments, stop at [DONE] / body end. Returns null when no
   * payload parsed at all (caller falls back to complete()); throws
   * OsError on mid-stream transport failure (no retry: deltas delivered).
   */
  private async consumeSse(
    response: Response,
    startedAt: number,
    onDelta: (delta: string) => void
  ): Promise<ModelResponse | null> {
    const body = response.body;
    if (!body) return null;
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let parsedData = false;
    let text = "";
    const notes: string[] = [];
    const toolAcc = new Map<number, StreamedToolCall>();

    const handleLine = (line: string): void => {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) return; // comments / event: / id: lines
      const payload = trimmed.slice("data:".length).trim();
      if (payload === "[DONE]") return; // terminator: read loop ends with the body
      let value: unknown;
      try {
        value = JSON.parse(payload);
      } catch {
        return; // keep-alive or junk line — skip
      }
      parsedData = true;
      const delta = extractDelta(value);
      if (delta === undefined) return;
      if (typeof delta.content === "string" && delta.content.length > 0) {
        text += delta.content;
        onDelta(delta.content);
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const entry of delta.tool_calls) {
          if (typeof entry !== "object" || entry === null) continue;
          const fragment = entry as {
            index?: unknown;
            id?: unknown;
            function?: { name?: unknown; arguments?: unknown };
          };
          const index =
            typeof fragment.index === "number" && Number.isFinite(fragment.index) ? fragment.index : 0;
          const slot = toolAcc.get(index) ?? { id: undefined, name: undefined, args: "" };
          if (typeof fragment.id === "string" && fragment.id.length > 0) slot.id = fragment.id;
          if (typeof fragment.function?.name === "string" && fragment.function.name.length > 0) {
            slot.name = fragment.function.name;
          }
          if (typeof fragment.function?.arguments === "string") {
            slot.args += fragment.function.arguments;
          }
          toolAcc.set(index, slot);
        }
      }
    };

    const flushLines = (): void => {
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) handleLine(line);
    };

    try {
      let reading = true;
      while (reading) {
        const { done, value } = await reader.read();
        if (done) {
          reading = false;
        } else {
          buffer += decoder.decode(value, { stream: true });
        }
        flushLines();
      }
      buffer += decoder.decode(); // flush the decoder's internal tail
      flushLines();
      if (buffer.length > 0) handleLine(buffer); // final unterminated line
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new OsError(
        "model_unavailable",
        `openai stream failed mid-flight (no retry — deltas already delivered): ${message}`,
        { retryable: true }
      );
    }

    if (!parsedData) return null; // not actually SSE content — fall back

    const toolCalls: ModelToolCall[] = [];
    const ordered = [...toolAcc.entries()].sort((a, b) => a[0] - b[0]);
    for (const [, slot] of ordered) {
      if (!slot.name) continue; // never received a name — unusable fragment
      const args = parseToolArgs(slot.args, slot.name, notes);
      if (args === null) continue;
      toolCalls.push({ id: slot.id ?? osId("call"), name: slot.name, args });
    }
    const finalText = text.length > 0 ? text : null;
    return envelope(textWithNotes(finalText, notes), toolCalls, this.modelTag, Date.now() - startedAt);
  }

  /** Successful call: reset the breaker streak. */
  private recordSuccess(): void {
    this.consecutiveFailures = 0;
    this.lastError = null;
  }

  /** Failed call: count once and maintain the breaker. */
  private recordFailure(err: unknown): void {
    this.consecutiveFailures += 1;
    this.lastError = err instanceof Error ? err.message : String(err);
    if (this.consecutiveFailures >= BREAKER_THRESHOLD) {
      this.breakerOpenUntil = Date.now() + BREAKER_COOLDOWN_MS;
    }
  }
}
