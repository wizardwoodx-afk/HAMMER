/**
 * SelfImpulse OS — core/context
 *
 * The context builder: everything one model turn is allowed to see, and
 * nothing more. It assembles the system prompt (space profile prompt +
 * persona preamble + recalled memory SUMMARIES + the off-the-record marker),
 * replays the conversation's sealed history (opened in-memory only), and
 * derives the tool manifest from the space's registered ToolDefs via a
 * minimal zod → JSON-schema walk. History content is SEALED at rest in
 * `messages.contentEnc` and opened only into ModelChatMessage strings for
 * the lifetime of the request — never logged, never persisted in plaintext.
 */

import { z } from "zod";
import type { Clock } from "@/main/os/kernel/clock";
import type { OsLimits } from "@/main/os/kernel/config";
import { WallViolationError } from "@/main/os/kernel/errors";
import type { SpaceContext } from "@/main/os/kernel/space";
import type { MemoryService, RecalledMemory } from "@/main/os/memory/types";
import { DESK_PROFILE } from "@/main/os/profiles/desk/profile";
import { HOME_PROFILE } from "@/main/os/profiles/home/profile";
import type { SpaceStore } from "@/main/os/storage/types";
import type { Conversation, Message } from "@/main/os/schemas/shared";
import type { SpaceKeyring } from "@/main/os/wall/keys";
import type { ModelChatMessage, ModelToolSpec } from "@/main/os/model/types";
import type { ToolDef } from "@/main/os/tools/types";
import type { ContextBuild } from "./types";
import type { ToolExecutor } from "./tools";

/** Constructor dependencies (all injectable; the runtime fills the defaults). */
export interface ContextBuilderDeps {
  /** The space's encrypted store — conversations + messages tables live here. */
  store: SpaceStore;
  /** The space's memory service (recall + compartment source for Desk). */
  memory: MemoryService;
  /** Injectable time (fixedClock in tests). */
  clock: Clock;
  /** The space keyring — opens sealed message bodies into memory only. */
  keyring: SpaceKeyring;
  /** Loop limits (recallWindow, contextTurns, maxTaskMs, maxTaskCostUnits). */
  limits: OsLimits;
  /** The tool executor whose registered defs become the tool manifest. */
  executor: ToolExecutor;
}

/** Live loop counters reflected into the build's budget snapshot. */
export interface LoopCounters {
  steps: number;
  toolCalls: number;
  elapsedMs: number;
  spentUnits: number;
}

/** Options for build(): continuation/resume affordances. */
export interface BuildOpts {
  /**
   * Append the user message as the final turn (default true). The loop passes
   * false when RESUMING a paused task — the checkpointed history already
   * contains the user turn, and re-appending would duplicate it.
   */
  appendUserMessage?: boolean;
  /** Current loop counters for the budget snapshot (default: all zero). */
  counters?: LoopCounters;
}

/* ------------------------------------------------------------------ */
/* zod → minimal JSON-schema parameters                                */
/* ------------------------------------------------------------------ */

/** The JSON-schema type token for one zod field (unknown → string). */
function primitiveTypeOf(schema: z.ZodType<unknown>): string {
  if (schema instanceof z.ZodString) return "string";
  if (schema instanceof z.ZodNumber || schema instanceof z.ZodBigInt) return "number";
  if (schema instanceof z.ZodBoolean) return "boolean";
  if (schema instanceof z.ZodEnum || schema instanceof z.ZodLiteral) return "string";
  return "string";
}

/** Unwrap optional/nullable/default/pipe wrappers down to the inner type. */
function unwrapSchema(schema: z.ZodType<unknown>): z.ZodType<unknown> {
  let inner = schema;
  // Bounded loop: wrapper chains are short by construction.
  for (let i = 0; i < 8; i += 1) {
    if (inner instanceof z.ZodOptional) inner = inner.unwrap() as z.ZodType<unknown>;
    else if (inner instanceof z.ZodNullable) inner = inner.unwrap() as z.ZodType<unknown>;
    else if (inner instanceof z.ZodDefault) inner = inner.unwrap() as z.ZodType<unknown>;
    else if (inner instanceof z.ZodPipe) inner = inner.out as z.ZodType<unknown>;
    else break;
  }
  return inner;
}

/** True when the field tolerates absence (optional/nullable/defaulted). */
function isOptionalField(schema: z.ZodType<unknown>): boolean {
  return (
    schema instanceof z.ZodOptional ||
    schema instanceof z.ZodNullable ||
    schema instanceof z.ZodDefault
  );
}

/**
 * zodShapeToParameters — walk a z.object's shape keys into the minimal
 * { type: "object", properties: { field → { type } }, required: [fields] }
 * manifest the model layer accepts. Passthrough objects are tolerated (their
 * declared keys still enumerate); non-object schemas degrade to an empty
 * object schema. Unknown field types fall back to "string".
 */
export function zodShapeToParameters(schema: z.ZodType<unknown>): Record<string, unknown> {
  const properties: Record<string, { type: string }> = {};
  const required: string[] = [];
  if (schema instanceof z.ZodObject) {
    const shape = schema.shape as Record<string, z.ZodType<unknown>>;
    for (const key of Object.keys(shape)) {
      const field = shape[key];
      if (field === undefined) continue;
      properties[key] = { type: primitiveTypeOf(unwrapSchema(field)) };
      if (!isOptionalField(field)) required.push(key);
    }
  }
  return { type: "object", properties, required };
}

/** Build the ModelToolSpec manifest for a set of ToolDefs (helper). */
export function specsForDefs(defs: readonly ToolDef[]): ModelToolSpec[] {
  return defs.map((def) => ({
    name: def.name,
    description: def.description,
    parameters: zodShapeToParameters(def.input),
  }));
}

/* ------------------------------------------------------------------ */
/* The builder                                                          */
/* ------------------------------------------------------------------ */

/**
 * ContextBuilder — one per space, owned by the AgentLoop. build() loads the
 * conversation row (for the off-record mode), recalls memories against the
 * user message (Desk: compartment-filtered by the most recent client
 * compartment), opens the rolling message history, and assembles the system
 * prompt. Recalled memories enter as SUMMARIES + the recall reason — the raw
 * sealed content never reaches the prompt.
 */
export class ContextBuilder {
  private readonly store: SpaceStore;
  private readonly memory: MemoryService;
  private readonly clock: Clock;
  private readonly keyring: SpaceKeyring;
  private readonly limits: OsLimits;
  private readonly executor: ToolExecutor;

  constructor(deps: ContextBuilderDeps) {
    this.store = deps.store;
    this.memory = deps.memory;
    this.clock = deps.clock;
    this.keyring = deps.keyring;
    this.limits = deps.limits;
    this.executor = deps.executor;
  }

  /** The space this builder serves (the store's space — never negotiable). */
  get space(): "home" | "desk" {
    return this.store.space;
  }

  /**
   * Build one turn's context. `history` (when given) is replayed verbatim in
   * front of the user message; otherwise the conversation's stored messages
   * are loaded and opened (last `limits.contextTurns` rows). Message content
   * is opened from its sealed envelope here and exists only inside the
   * returned ModelChatMessage strings.
   */
  async build(
    ctx: SpaceContext,
    conversationId: string,
    userMessage: string,
    history?: readonly ModelChatMessage[],
    opts: BuildOpts = {}
  ): Promise<ContextBuild> {
    if (ctx.space !== this.store.space) {
      // The wall: a foreign context must never see this space's build.
      throw new WallViolationError(
        this.store.space,
        ctx.space,
        "context build crossed spaces"
      );
    }

    const conversations = this.store.table<Conversation>("conversations");
    const messagesTable = this.store.table<Message>("messages");
    const conversation = await conversations.get(conversationId);
    const offRecord = (conversation?.mode ?? "chat") === "off_record";

    // Desk compartment: the most recent memory row that names one, or null —
    // the recall query stays inside the active client compartment.
    const compartment = this.store.space === "desk" ? await this.activeDeskCompartment() : null;

    const recalled: RecalledMemory[] = await this.memory.recall({
      text: userMessage,
      compartment,
      limit: this.limits.recallWindow,
    });

    // Prior turns: caller-supplied replay, else the sealed conversation log.
    let prior: ModelChatMessage[];
    if (history !== undefined) {
      prior = [...history];
    } else {
      const rows = await messagesTable.find({
        where: { conversationId },
        orderBy: { field: "createdAt", order: "asc" },
      });
      prior = rows.slice(-this.limits.contextTurns).map((row) => ({
        role: row.role,
        content: this.keyring.open(row.contentEnc),
      }));
    }

    const messages: ModelChatMessage[] = [...prior];
    if (opts.appendUserMessage !== false) {
      messages.push({ role: "user", content: userMessage });
    }

    const counters = opts.counters ?? { steps: 0, toolCalls: 0, elapsedMs: 0, spentUnits: 0 };
    const budget = {
      steps: counters.steps,
      toolCalls: counters.toolCalls,
      msRemaining: Math.max(0, this.limits.maxTaskMs - counters.elapsedMs),
      costRemaining: Math.max(0, this.limits.maxTaskCostUnits - counters.spentUnits),
    };

    return {
      system: this.systemPrompt(recalled, offRecord),
      messages,
      tools: this.executor.specs(),
      recalled,
      budget,
    };
  }

  /** Compose the system prompt from its four documented sections. */
  private systemPrompt(recalled: readonly RecalledMemory[], offRecord: boolean): string {
    const base = this.store.space === "home" ? HOME_PROFILE.systemPrompt : DESK_PROFILE.systemPrompt;
    const parts: string[] = [base, `SPACE: ${this.store.space}`];
    if (recalled.length > 0) {
      // Summaries + recall reason ONLY — never the sealed raw content.
      const bullets = recalled.map((item) => `- ${item.record.summary} (recalled: ${item.reason})`);
      parts.push(`RECALLED MEMORIES:\n${bullets.join("\n")}`);
    }
    if (offRecord) {
      parts.push("OFF THE RECORD: this conversation is off the record — nothing from it may be written to memory.");
    }
    return parts.join("\n\n");
  }

  /**
   * The Desk space's most recently referenced client compartment: the newest
   * memory row that carries a non-null compartment, or null when none do.
   * Home never asks (compartments do not exist there).
   */
  private async activeDeskCompartment(): Promise<string | null> {
    const records = await this.memory.list({});
    for (const record of records) {
      if (record.compartment !== null) return record.compartment;
    }
    return null;
  }
}
