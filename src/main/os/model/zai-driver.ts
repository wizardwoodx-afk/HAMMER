/**
 * SelfImpulse OS — model/zai-driver
 *
 * The sandbox SDK driver (z-ai-web-dev-sdk) — the ONLY file under src/os
 * allowed to import the SDK. The client is created lazily and cached on
 * globalThis (key __selfimpulseOsZai) so dev hot-reloads do not leak
 * instances; transient failures retry twice (800ms / 2400ms backoff); three
 * consecutive exhausted calls open a 60s circuit breaker — the house
 * pattern from src/lib/engine/model/zai-adapter, rebuilt for the OS's
 * ModelRequest / ModelResponse contracts.
 *
 * The SDK exposes NO tool-call API, so tools are honoured through a
 * TWO-STEP protocol: (1) the completion prompt appends a tools manifest and
 * instructs the model to answer STRICTLY as {"tool":...,"args":{...}} or
 * {"text":"..."}; (2) the answer is parsed with zod — a tool intent becomes
 * a ModelToolCall (id call_<hex>), anything else is plain text. Answers
 * that are not valid JSON simply count as text (the loop stays alive).
 *
 * Streaming is HONEST, not real: the SDK has no streaming endpoint here, so
 * stream() completes once and replays the final text as ~12 evenly sized
 * deltas — the UI stays live, and nothing pretends to be token streaming.
 */

import ZAI from "z-ai-web-dev-sdk";
import { z } from "zod";
import { osId } from "@/main/os/kernel/ids";
import { OsError, isOsError } from "@/main/os/kernel/errors";
import { CostLedgerImpl } from "./budget";
import type {
  ModelDriver,
  ModelRequest,
  ModelResponse,
  ModelToolCall,
  ModelToolSpec,
} from "./types";

/** The SDK client type (constructed once, cached on globalThis). */
type ZaiClient = Awaited<ReturnType<typeof ZAI.create>>;

/* ------------------------------------------------------------------ */
/* Options + constants                                                 */
/* ------------------------------------------------------------------ */

/** Constructor options (production needs none — the SDK reads its env). */
export interface ZaiDriverOpts {
  /** Per-call timeout for SDK completions, ms (default 60_000). */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 60_000;

const ZaiDriverOptsSchema = z.object({
  timeoutMs: z.number().int().positive().max(600_000).default(DEFAULT_TIMEOUT_MS),
});

/** Total attempts per call: the initial one plus two retries. */
const RETRYABLE_ATTEMPTS = 3;
/** Backoff before retry 1 and retry 2 (deterministic on purpose). */
const RETRY_BACKOFF_MS: readonly number[] = [800, 2_400];

/** Circuit breaker: 3 consecutive exhausted calls -> 60s cooldown. */
const BREAKER_THRESHOLD = 3;
const BREAKER_COOLDOWN_MS = 60_000;

/** Runtime health snapshot for observability and tests. */
export interface ZaiDriverStats {
  available: boolean;
  consecutiveFailures: number;
  breakerOpenUntil: number;
  lastError: string | null;
}

/* ------------------------------------------------------------------ */
/* Global state (survives module reloads, exactly like zai-adapter)      */
/* ------------------------------------------------------------------ */

interface ZaiDriverState {
  client: ZaiClient | null;
  initPromise: Promise<ZaiClient> | null;
  consecutiveFailures: number;
  lastError: string | null;
  breakerOpenUntil: number;
}

const globalForZai = globalThis as unknown as { __selfimpulseOsZai?: ZaiDriverState };

function state(): ZaiDriverState {
  if (!globalForZai.__selfimpulseOsZai) {
    globalForZai.__selfimpulseOsZai = {
      client: null,
      initPromise: null,
      consecutiveFailures: 0,
      lastError: null,
      breakerOpenUntil: 0,
    };
  }
  return globalForZai.__selfimpulseOsZai;
}

/* ------------------------------------------------------------------ */
/* Tool-protocol helpers                                               */
/* ------------------------------------------------------------------ */

/** The strict-JSON answer the model is asked for when tools are offered. */
const ToolAnswerSchema = z.union([
  z.object({
    tool: z.string().min(1),
    args: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({ text: z.string() }),
]);

/** Outcome of parsing a two-step tool answer. */
interface ToolAnswer {
  text: string | null;
  toolCalls: readonly ModelToolCall[];
}

/**
 * Strip a wrapping markdown code fence, if any, so fenced JSON still parses.
 */
function stripCodeFence(value: string): string {
  const trimmed = value.trim();
  const fence = trimmed.match(/^```[a-zA-Z]*\s*([\s\S]*?)\s*```$/);
  return fence ? fence[1].trim() : trimmed;
}

/**
 * Render the conversation history as one compact user payload. The SDK's
 * two-message contract (system as assistant-preamble + one user message)
 * means the whole history travels as a labelled transcript; tool results
 * are labelled with the tool that produced them.
 */
function renderTurns(messages: readonly { role: string; content: string; toolName?: string; toolCallId?: string }[]): string {
  if (messages.length === 0) return "(conversation start)";
  return messages
    .map((message) => {
      if (message.role === "tool") {
        const which = message.toolName ?? message.toolCallId ?? "tool";
        return `[tool ${which}] ${message.content}`;
      }
      return `[${message.role}] ${message.content}`;
    })
    .join("\n\n");
}

/**
 * Build the tools manifest appended to the assistant preamble when the
 * request offers tools: names, descriptions, argument schemas and the
 * strict-JSON answer contract.
 */
function buildToolManifest(tools: readonly ModelToolSpec[]): string {
  if (tools.length === 0) return "";
  const lines = [
    "TOOL PROTOCOL — the platform executes tools for you; you never execute anything.",
    "Available tools:",
  ];
  for (const tool of tools) {
    lines.push(`- ${tool.name}: ${tool.description}`);
    lines.push(`  arguments JSON schema: ${JSON.stringify(tool.parameters)}`);
  }
  lines.push("");
  lines.push(
    'Reply with EXACTLY ONE of these JSON forms and nothing else (no prose, no code fences):',
    '  {"tool":"<name>","args":{ ... }}   — when you want a tool called',
    '  {"text":"..."}                      — when you do not',
    "The JSON must be your entire reply."
  );
  return lines.join("\n");
}

/** Extract the completion text, tolerating non-string content. */
function extractContent(completion: unknown): string {
  if (typeof completion !== "object" || completion === null) return "";
  const choices = (completion as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) return "";
  const message = (choices[0] as { message?: { content?: unknown } } | undefined)?.message;
  const content = message?.content;
  if (typeof content === "string") return content;
  // Vision-style content arrays: concatenate their text parts, drop the rest.
  if (Array.isArray(content)) {
    return content
      .map((part) =>
        typeof part === "object" && part !== null && typeof (part as { text?: unknown }).text === "string"
          ? (part as { text: string }).text
          : ""
      )
      .join("");
  }
  return "";
}

/** Plain setTimeout-based delay between retry attempts. */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Heuristics for transient SDK failures worth retrying (blinded text). */
function isTransientError(err: unknown): boolean {
  if (isOsError(err)) return err.retryable;
  if (err instanceof TypeError) return true; // network-layer faults
  const message = err instanceof Error ? err.message : String(err);
  return /429|rate.?limit|timeout|timed out|network|econn|fetch failed|socket|5\d\d/i.test(message);
}

/** Turn one error into a blinded one-line summary for error messages. */
function blindSummary(err: unknown): string {
  if (isOsError(err)) return err.message;
  if (err instanceof Error) return err.message;
  return String(err);
}

/** Estimated output size: text plus serialised tool calls. */
function outputChars(text: string | null, toolCalls: readonly ModelToolCall[]): number {
  let total = text === null ? 0 : text.length;
  for (const call of toolCalls) {
    total += call.name.length + call.id.length + JSON.stringify(call.args).length;
  }
  return total;
}

/* ------------------------------------------------------------------ */
/* Driver                                                              */
/* ------------------------------------------------------------------ */

/**
 * ZaiDriver — ModelDriver over the sandbox SDK (chat completions with
 * thinking disabled). Tool support is emulated via the strict-JSON
 * two-step protocol described in the module header.
 */
export class ZaiDriver implements ModelDriver {
  readonly id = "zai";
  readonly modelTag = "zai-chat";
  private readonly timeoutMs: number;

  constructor(opts: ZaiDriverOpts = {}) {
    const parsed = ZaiDriverOptsSchema.parse(opts);
    this.timeoutMs = parsed.timeoutMs;
  }

  /**
   * True when the SDK client is cached on globalThis AND the breaker is
   * closed. When the client is cold this also fires a non-blocking
   * ensureReady() probe (constructs the client without any model call,
   * never throws) — so a fresh process reports false for the first
   * milliseconds and flips to true as soon as the probe lands.
   */
  available(): boolean {
    const s = state();
    if (s.client) return Date.now() >= s.breakerOpenUntil;
    void this.ensureReady();
    return false;
  }

  /**
   * Construct the SDK client WITHOUT any model call; resolves false on
   * failure and never throws. Used by health probes and by available().
   */
  async ensureReady(): Promise<boolean> {
    const s = state();
    if (s.client) return true;
    try {
      await this.getClient();
      return true;
    } catch (err) {
      s.lastError = blindSummary(err);
      return false;
    }
  }

  /** Observability snapshot (mirrors the zai adapter's stats surface). */
  stats(): ZaiDriverStats {
    const s = state();
    return {
      available: s.client !== null && Date.now() >= s.breakerOpenUntil,
      consecutiveFailures: s.consecutiveFailures,
      breakerOpenUntil: s.breakerOpenUntil,
      lastError: s.lastError,
    };
  }

  /**
   * One completion through the SDK. Transient failures retry twice with
   * backoff; exhaustion throws OsError("model_unavailable", retryable:
   * true). Tool intents detected in the strict-JSON answer become tool
   * calls; plain answers become text. latencyMs is measured end to end.
   */
  async complete(request: ModelRequest): Promise<ModelResponse> {
    const s = state();
    if (Date.now() < s.breakerOpenUntil) {
      const seconds = Math.ceil((s.breakerOpenUntil - Date.now()) / 1000);
      throw new OsError(
        "model_unavailable",
        `zai driver circuit open for another ${seconds}s (last error: ${s.lastError ?? "unknown"})`,
        { retryable: false, detail: { cooldownSeconds: seconds } }
      );
    }

    const startedAt = Date.now();
    // Preamble: system prompt + hard output ceiling + tools manifest.
    const preamble = `${request.system}\n\nKeep the response under ${request.maxOutputChars} characters unless told otherwise.`;
    const manifest = buildToolManifest(request.tools);
    const messages = [
      {
        role: "assistant" as const,
        content: manifest.length > 0 ? `${preamble}\n\n${manifest}` : preamble,
      },
      { role: "user" as const, content: renderTurns(request.messages) },
    ];

    let lastError: unknown = null;
    for (let attempt = 0; attempt < RETRYABLE_ATTEMPTS; attempt += 1) {
      if (attempt > 0) await delay(RETRY_BACKOFF_MS[attempt - 1]);
      try {
        const client = await this.getClient();
        const completion = await this.withTimeout(
          client.chat.completions.create({
            messages,
            thinking: { type: "disabled" },
          }),
          this.timeoutMs
        );
        const content = extractContent(completion);
        if (content.trim().length === 0) {
          throw new OsError("model_unavailable", "zai returned an empty completion", {
            retryable: true,
          });
        }
        const answer = this.parseToolAnswer(content, request.tools);
        s.consecutiveFailures = 0;
        s.lastError = null;
        return {
          text: answer.text,
          toolCalls: answer.toolCalls,
          provider: "zai",
          model: this.modelTag,
          latencyMs: Date.now() - startedAt,
          costUnits: CostLedgerImpl.estimateCostUnits("zai", outputChars(answer.text, answer.toolCalls)),
          degraded: false,
        };
      } catch (err) {
        lastError = err;
        if (!isTransientError(err)) break; // fatal: fail fast below
      }
    }

    // Exhausted (or fatal): count once toward the breaker and surface.
    s.consecutiveFailures += 1;
    s.lastError = blindSummary(lastError);
    if (s.consecutiveFailures >= BREAKER_THRESHOLD) {
      s.breakerOpenUntil = Date.now() + BREAKER_COOLDOWN_MS;
    }
    const transient = lastError !== null && isTransientError(lastError);
    throw new OsError(
      "model_unavailable",
      `zai driver failed after ${RETRYABLE_ATTEMPTS} attempts: ${blindSummary(lastError)}`,
      { retryable: transient }
    );
  }

  /**
   * Streamed completion, honestly simulated: the SDK has no streaming
   * endpoint in this sandbox, so complete() runs once and the final text
   * is replayed as ~12 evenly sized deltas. onDelta therefore stays live
   * for chat UIs, and the returned ModelResponse is exactly the completed
   * one (same cost units, same latency).
   */
  async stream(request: ModelRequest, onDelta: (delta: string) => void): Promise<ModelResponse> {
    const response = await this.complete(request);
    const text = response.text ?? "";
    if (text.length > 0) {
      for (const chunk of chunkText(text, 12)) {
        onDelta(chunk);
      }
    }
    return response;
  }

  /* ---------------------------------------------------------------- */
  /* Internals                                                          */
  /* ---------------------------------------------------------------- */

  /** Lazy client: created once, cached on globalThis, init deduplicated. */
  private async getClient(): Promise<ZaiClient> {
    const s = state();
    if (s.client) return s.client;
    if (!s.initPromise) {
      s.initPromise = ZAI.create()
        .then((client) => {
          s.client = client;
          s.consecutiveFailures = 0;
          s.lastError = null;
          return client;
        })
        .catch((err: unknown) => {
          s.initPromise = null;
          throw err;
        });
    }
    return s.initPromise;
  }

  /**
   * Race a promise against a timeout. The losing racer is silenced (its
   * eventual rejection is pre-handled) so a timeout never produces an
   * unhandled rejection behind us.
   */
  private async withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
    const guarded = promise.then(
      () => undefined,
      () => undefined
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new OsError("model_unavailable", `zai call timed out after ${timeoutMs}ms`, {
              retryable: true,
            })
          ),
        timeoutMs
      );
    });
    try {
      return await Promise.race([promise, timeout]);
    } finally {
      clearTimeout(timer);
      void guarded;
    }
  }

  /**
   * Parse the strict-JSON tool answer (step two of the protocol). A valid
   * {"tool","args"} referencing an offered tool becomes a ModelToolCall;
   * {"text"} becomes plain text; anything else (prose, malformed JSON,
   * hallucinated tool names) degrades gracefully to plain text so the loop
   * never dies on the protocol.
   */
  private parseToolAnswer(content: string, tools: readonly ModelToolSpec[]): ToolAnswer {
    if (tools.length === 0) {
      return { text: content, toolCalls: [] };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(stripCodeFence(content));
    } catch {
      return { text: content, toolCalls: [] }; // plain prose answer
    }
    const answer = ToolAnswerSchema.safeParse(parsed);
    if (!answer.success) {
      return { text: content, toolCalls: [] };
    }
    if ("tool" in answer.data) {
      const name = answer.data.tool;
      if (!tools.some((tool) => tool.name === name)) {
        // Hallucinated tool name — answer as text instead of a doomed call.
        return { text: content, toolCalls: [] };
      }
      const args = answer.data.args ?? {};
      return {
        text: null,
        toolCalls: [{ id: osId("call"), name, args }],
      };
    }
    return { text: answer.data.text, toolCalls: [] };
  }
}

/**
 * Split text into at most `target` evenly sized, non-empty chunks that
 * concatenate back to the original (used by the simulated streaming).
 */
function chunkText(text: string, target: number): string[] {
  const count = Math.min(Math.max(1, target), Math.max(1, text.length));
  const size = Math.ceil(text.length / count);
  const chunks: string[] = [];
  for (let offset = 0; offset < text.length; offset += size) {
    chunks.push(text.slice(offset, offset + size));
  }
  return chunks;
}
