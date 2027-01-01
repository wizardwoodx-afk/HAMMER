/**
 * SelfImpulse OS — model/sim (deterministic persona engine)
 *
 * The offline brain of the live demo: a ModelDriver that genuinely thinks,
 * calls tools and answers in persona with ZERO external API. Both sealed
 * agents are served from here — the `space` on every ModelRequest decides
 * which lexicon, intent table, tool map and VOICE answers.
 *
 * complete() decision tree (deterministic, no randomness):
 *   1. messages contain role:"tool" entries (tool phase) → synthesize the
 *      final answer FROM those tool results, concretely;
 *   2. else, Home crisis screen first — a crisis overrides everything
 *      (no tools, no jokes, resources only);
 *   3. else classify → extract → planTools against the request's tool list;
 *      when the plan is non-empty, return the toolCalls;
 *   4. else synthesize the direct reply in persona.
 *
 * stream() = complete() + ~14 character-chunk deltas. Cost is always 0;
 * the driver is always available (it is the OS's never-fail floor).
 */

import { z } from "zod";
import { systemClock, type Clock } from "@/main/os/kernel/clock";
import type {
  ModelChatMessage,
  ModelDriver,
  ModelRequest,
  ModelResponse,
  ModelToolCall,
} from "@/main/os/model/types";
import { classify } from "./intents";
import { crisisResponse, detectCrisis } from "./crisis";
import { extract } from "./extract";
import { planTools } from "./planner";
import { synthesize, type SimToolResultRef } from "./persona";

/* ------------------------------------------------------------------ */
/* Public barrel (the whole sim brain in one import)                    */
/* ------------------------------------------------------------------ */

export { HOME_TOKENS, DESK_TOKENS, scoreTokens, type TokenScore } from "./lexicon";
export {
  classify,
  type ClassifyResult,
  type SimIntent,
} from "./intents";
export {
  CRISIS_RESOURCES,
  crisisResponse,
  detectCrisis,
  type CrisisCheck,
  type CrisisKind,
} from "./crisis";
export {
  extract,
  formatDayLabel,
  personLabel,
  type SimAmountRef,
  type SimDateRef,
  type SimEntities,
  type SimIntentFlags,
  type SimMoodRef,
  type SimPersonRef,
  type SimPreferenceRef,
} from "./extract";
export { planTools } from "./planner";
export {
  synthesize,
  DESK_VOICE,
  HOME_VOICE,
  type SimToolResultRef,
  type SynthesizeParts,
  type VoiceExample,
} from "./persona";
export {
  classifySpace,
  redirectOffer,
  type LikelySpace,
  type SpaceGuess,
} from "./wrongspace";

/* ------------------------------------------------------------------ */
/* Tool-message parsing                                                 */
/* ------------------------------------------------------------------ */

/**
 * The envelope tools report back as message content — either a ToolOkResult
 * JSON ({ ok, summary, data }) or a plain string; both are tolerated.
 */
const ToolEnvelope = z.object({
  ok: z.boolean().optional(),
  summary: z.string().optional(),
  data: z.record(z.string(), z.unknown()).optional(),
});

/** Parse one role:"tool" message into the persona's tool-result shape. */
function parseToolMessage(message: ModelChatMessage): SimToolResultRef {
  const tool = message.toolName ?? "unknown";
  const content = message.content ?? "";
  let summary = content.trim();
  let data: Record<string, unknown> | undefined;
  if (summary.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(summary);
      const envelope = ToolEnvelope.safeParse(parsed);
      if (envelope.success) {
        if (typeof envelope.data.summary === "string") summary = envelope.data.summary;
        if (envelope.data.data !== undefined) data = envelope.data.data;
      } else if (typeof parsed === "object" && parsed !== null) {
        data = parsed as Record<string, unknown>;
      }
    } catch {
      // Not JSON after all — keep the raw text as the summary.
    }
  }
  if (summary.length > 400) summary = `${summary.slice(0, 397)}…`;
  return data === undefined ? { tool, summary } : { tool, summary, data };
}

/** Index of the LAST message with the given role (-1 when absent). */
function lastIndexOfRole(messages: readonly ModelChatMessage[], role: ModelChatMessage["role"]): number {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === role) return i;
  }
  return -1;
}

/** The last user message's content ("" when there is none). */
function latestUserText(messages: readonly ModelChatMessage[]): string {
  const index = lastIndexOfRole(messages, "user");
  return index === -1 ? "" : messages[index].content;
}

/**
 * The loop is in its tool phase when the newest non-user message is a tool
 * result: [user, assistant(toolCalls), tool]. A NEWER user message after a
 * tool result means a fresh turn — plan again, don't replay old results.
 */
function inToolPhase(messages: readonly ModelChatMessage[]): boolean {
  const lastTool = lastIndexOfRole(messages, "tool");
  const lastUser = lastIndexOfRole(messages, "user");
  return lastTool !== -1 && lastUser < lastTool;
}

/** Enforce the request's hard output ceiling (never mid-word mattered). */
function clipText(text: string | null, maxOutputChars: number): string | null {
  if (text === null) return null;
  if (maxOutputChars <= 0) return "";
  if (text.length <= maxOutputChars) return text;
  return `${text.slice(0, Math.max(0, maxOutputChars - 1))}…`;
}

/** Split a text into ~n character chunks (deterministic slicing). */
function chunkText(text: string, target: number): string[] {
  if (text.length === 0) return [];
  const size = Math.max(4, Math.ceil(text.length / target));
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += size) chunks.push(text.slice(i, i + size));
  return chunks;
}

/* ------------------------------------------------------------------ */
/* The driver                                                           */
/* ------------------------------------------------------------------ */

/** Options for SimDriver. The clock is injectable for deterministic tests. */
export interface SimDriverOpts {
  /** Time source for date resolution + latency; defaults to systemClock. */
  readonly clock?: Clock;
}

/**
 * SimDriver — the deterministic persona engine behind both agents.
 * id "sim", modelTag "sim-persona-v1", always available, always free
 * (costUnits 0). See the module header for the complete() decision tree.
 */
export class SimDriver implements ModelDriver {
  readonly id = "sim";
  readonly modelTag = "sim-persona-v1";
  private readonly clock: Clock;

  constructor(opts: SimDriverOpts = {}) {
    this.clock = opts.clock ?? systemClock;
  }

  available(): boolean {
    return true;
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
    const startedAt = this.clock.epochMs();
    const userText = latestUserText(request.messages);
    const messages = request.messages;

    let text: string | null = null;
    let toolCalls: readonly ModelToolCall[] = [];

    if (inToolPhase(messages)) {
      // Phase 1 — tools have run; answer FROM their results, concretely.
      const toolResults = messages
        .filter((message) => message.role === "tool")
        .map((message) => parseToolMessage(message));
      const intent = classify(userText, request.space).intent;
      const entities = extract(userText, request.space, this.clock);
      text = synthesize(request.space, {
        intent,
        entities,
        toolResults,
        recalled: [],
        userText,
      });
    } else {
      // Phase 2 — a Home crisis overrides everything: no tools, no jokes.
      const homeCrisis = request.space === "home" ? detectCrisis(userText) : null;
      if (homeCrisis !== null && homeCrisis.crisis) {
        text = crisisResponse(homeCrisis.kind ?? "self_harm");
      } else {
        // Phase 3/4 — plan tools, else answer directly in persona.
        const intent = classify(userText, request.space).intent;
        const entities = extract(userText, request.space, this.clock);
        toolCalls = planTools(intent, entities, request.tools, request.space);
        if (toolCalls.length === 0) {
          text = synthesize(request.space, {
            intent,
            entities,
            toolResults: [],
            recalled: [],
            userText,
          });
        }
      }
    }

    const latencyMs = Math.max(0, this.clock.epochMs() - startedAt);
    return {
      text: clipText(text, request.maxOutputChars),
      toolCalls,
      provider: "sim",
      model: this.modelTag,
      latencyMs,
      costUnits: 0,
      degraded: false,
    };
  }

  async stream(
    request: ModelRequest,
    onDelta: (delta: string) => void
  ): Promise<ModelResponse> {
    const response = await this.complete(request);
    if (response.text !== null && typeof onDelta === "function") {
      for (const chunk of chunkText(response.text, 14)) onDelta(chunk);
    }
    return response;
  }
}

/** Build a fresh SimDriver with an injectable clock (tests pass fixedClock). */
export function createSimDriver(opts: SimDriverOpts = {}): SimDriver {
  return new SimDriver(opts);
}

const globalForSim = globalThis as unknown as {
  __selfimpulseOsSimDriver?: SimDriver;
};

/**
 * The process-wide SimDriver singleton (memoised on globalThis, hot-reload
 * safe, default system clock). This is the export the late-bound sim
 * loader in model/sim-loader picks up.
 */
export function simDriver(): SimDriver {
  if (globalForSim.__selfimpulseOsSimDriver === undefined) {
    globalForSim.__selfimpulseOsSimDriver = createSimDriver();
  }
  return globalForSim.__selfimpulseOsSimDriver;
}

/** Test affordance: drop the singleton so the next call rebuilds it. */
export function resetSimDriverForTests(): void {
  delete globalForSim.__selfimpulseOsSimDriver;
}
