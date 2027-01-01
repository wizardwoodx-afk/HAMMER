/**
 * SelfImpulse OS — core/tools
 *
 * The tool executor: the ONLY path from a model tool call to a ToolDef's
 * run(). Order of operations, never skipped:
 *   find def → zod-validate args → policy.check → (approve? pause) →
 *   consume approval on resume → mint one-shot capability → run guarded →
 *   consume capability → emit bus event → wrap untrusted result content.
 *
 * Unknown tools DO NOT EXIST (default deny — not_found refusal, never
 * executed). The executor also owns the per-space ToolDef registry and
 * mirrors registrations into the space's ToolPolicyRegistry (when the row is
 * not already present), so a registered tool is always runnable.
 *
 * Ordering contract: PolicyEngine snapshots the registry table at its
 * construction, so `register()` every ToolDef BEFORE calling bindPolicy().
 */

import type { Clock } from "@/main/os/kernel/clock";
import { osId, ID_PREFIXES } from "@/main/os/kernel/ids";
import { OsError, toOsError, WallViolationError } from "@/main/os/kernel/errors";
import type { SpaceContext } from "@/main/os/kernel/space";
import type { SpaceEventBus } from "@/main/os/kernel/bus";
import { buildApprovalDraft, hashArgs } from "@/main/os/policy/approval";
import { untrustedTags } from "@/main/os/policy/provenance";
import { wrapUntrusted, type UntrustedSource } from "@/main/os/policy/injection";
import { PolicyEngine } from "@/main/os/policy/engine";
import type { ToolPolicyRegistry } from "@/main/os/policy/registry";
import type { PolicyDecision, ProvenanceLedger } from "@/main/os/policy/types";
import type { SpaceStore, SpaceTable } from "@/main/os/storage/types";
import type { ApprovalRecord, TaskRecord } from "@/main/os/schemas/shared";
import type { ModelToolCall, ModelToolSpec } from "@/main/os/model/types";
import type {
  ToolCapability,
  ToolContext,
  ToolDef,
  ToolResult,
  ToolStoreAccess,
} from "@/main/os/tools/types";
import { specsForDefs } from "./context";

/** Constructor dependencies. `policy` is late-bound via bindPolicy(). */
export interface ToolExecutorDeps {
  /** The space this executor serves — its store stamps every row. */
  space: "home" | "desk";
  /** The space's encrypted store; tools reach it only via ToolContext. */
  store: SpaceStore;
  /** The space's tool policy registry (register() mirrors rows into it). */
  registry: ToolPolicyRegistry;
  /** Injectable time (fixedClock in tests). */
  clock: Clock;
  /** The space's bus — 'tool.executed' / 'tool.refused' / 'approval.created'. */
  bus: SpaceEventBus;
}

/** The pause branch of an approval: the loop must stop and ask the user. */
export type ExecuteOutcome =
  | { result: ToolResult; decision: PolicyDecision; approval?: ApprovalRecord }
  | { pause: ApprovalRecord };

/** One-shot capability TTL: 90 seconds, then the token is worthless. */
const CAPABILITY_TTL_MS = 90_000;

/** The single sanctioned widening from typed TableName to any string table. */
function storeAccess(store: SpaceStore): ToolStoreAccess {
  return {
    table: <R extends { id: string }>(name: string): SpaceTable<R> =>
      store.table<R>(name as Parameters<SpaceStore["table"]>[0]),
  };
}

/** Mint a fresh one-shot capability for one tool call (revoked after run). */
function mintCapability(tool: string, clock: Clock): ToolCapability {
  const expiresAt = new Date(clock.epochMs() + CAPABILITY_TTL_MS).toISOString();
  const capability: ToolCapability = {
    token: osId(ID_PREFIXES.token),
    issuedFor: tool,
    expiresAt,
    revoked: false,
    consume() {
      capability.revoked = true;
    },
  };
  return capability;
}

/**
 * ToolExecutor — one per space. Holds the ToolDef map, mirrors policy rows,
 * executes validated+permitted calls with a one-shot capability, and feeds
 * the model only fenced content when untrusted provenance rode along.
 */
export class ToolExecutor {
  readonly space: "home" | "desk";
  private readonly defs = new Map<string, ToolDef>();
  private readonly store: SpaceStore;
  private readonly registry: ToolPolicyRegistry;
  private readonly clock: Clock;
  private readonly bus: SpaceEventBus;
  private policy: PolicyEngine | null = null;

  constructor(deps: ToolExecutorDeps) {
    this.space = deps.space;
    this.store = deps.store;
    this.registry = deps.registry;
    this.clock = deps.clock;
    this.bus = deps.bus;
  }

  /**
   * Late-bind the policy engine. The engine COPIES the registry table at
   * construction, so register every ToolDef first, then bind — an engine
   * bound before registration will deny the late rows.
   */
  bindPolicy(engine: PolicyEngine): void {
    if (engine.space !== this.space) {
      throw new WallViolationError(this.space, engine.space, "executor bound to a foreign policy engine");
    }
    this.policy = engine;
  }

  /**
   * Register ToolDefs into this space's executor. Foreign-space defs are a
   * wall violation; every def's policy row is mirrored into the registry
   * when not already present (seed rows win — curated defaults stay).
   */
  register(defs: readonly ToolDef[]): void {
    for (const def of defs) {
      if (def.space !== this.space) {
        throw new WallViolationError(
          this.space,
          def.space,
          `tool '${def.name}' lives in ${def.space} and cannot register in ${this.space}`
        );
      }
      this.defs.set(def.name, def);
      if (!this.registry.has(def.name)) {
        this.registry.register({
          name: def.name,
          level: def.level,
          reversible: def.reversible,
          externalSideEffect: def.externalSideEffect ?? false,
        });
      }
    }
  }

  /** The registered ToolDef names, sorted. */
  names(): readonly string[] {
    return [...this.defs.keys()].sort();
  }

  /** The manifest for the registered defs EXCEPT 'never'-level rows. */
  specs(): readonly ModelToolSpec[] {
    const allowed = [...this.defs.values()].filter(
      (def) => this.registry.levelOf(def.name) !== "never"
    );
    return specsForDefs(allowed);
  }

  /**
   * specFor — the manifest for an arbitrary set of defs (the ContextBuilder
   * path uses specs(); this is the documented primitive).
   */
  specFor(defs: readonly ToolDef[]): ModelToolSpec[] {
    return specsForDefs(defs);
  }

  /**
   * Execute one model tool call. Steps: find def (unknown ⇒ not_found
   * refusal, never executed) → zod validate (failure ⇒ schema_invalid
   * refusal) → policy.check (deny ⇒ refused ToolResult; approve ⇒ approval +
   * pause unless resuming with opts.approvalId, which is consumed against
   * hashArgs of the exact call) → mint capability → run guarded → consume
   * capability → emit 'tool.executed'/'tool.refused'. Untrusted provenance
   * wraps the model-facing content via contentForModel(), not here.
   */
  async execute(
    call: ModelToolCall,
    ctx: SpaceContext,
    task: TaskRecord,
    provenance: ProvenanceLedger,
    opts: { approvalId?: string } = {}
  ): Promise<ExecuteOutcome> {
    if (ctx.space !== this.space || task.space !== this.space) {
      throw new WallViolationError(this.space, ctx.space, "tool execute crossed spaces");
    }

    // (1) Unknown tool: does not exist — refused, never executed.
    const def = this.defs.get(call.name);
    if (def === undefined) {
      const error = new OsError("not_found", `tool '${call.name}' is not registered in ${this.space}`, {
        tool: call.name,
      });
      this.emitRefused(task.id, call.name, "not_found");
      return {
        result: { ok: false, error },
        decision: {
          verdict: "deny",
          level: "never",
          reason: `unknown tool '${call.name}' is not registered in ${this.space}`,
        },
      };
    }

    // (2) Zod validation — the only validator; junk fails closed.
    const parsed = def.input.safeParse(call.args);
    if (!parsed.success) {
      const error = new OsError("schema_invalid", `tool '${call.name}' arguments failed validation`, {
        tool: call.name,
      });
      this.emitRefused(task.id, call.name, "schema_invalid");
      return {
        result: { ok: false, error },
        decision: {
          verdict: "deny",
          level: "never",
          reason: `tool '${call.name}' arguments failed zod validation`,
        },
      };
    }

    // (3) Policy — ordinary code decides, never the model.
    const policy = this.requirePolicy();
    const decision = policy.check({
      tool: call.name,
      space: this.space,
      args: call.args,
      provenance,
      externalSideEffect: def.externalSideEffect ?? false,
    });

    if (decision.verdict === "deny") {
      const error = new OsError("policy_denied", decision.reason, { tool: call.name });
      this.emitRefused(task.id, call.name, "policy_denied");
      return { result: { ok: false, error }, decision };
    }

    if (decision.verdict === "approve") {
      // First pass: create the approval and pause the loop.
      if (opts.approvalId === undefined) {
        const draft = buildApprovalDraft({
          tool: call.name,
          args: call.args,
          preview: def.preview(parsed.data),
          taskId: task.id,
          reason: decision.reason,
          strength: decision.strength,
        });
        const approval = await policy.approvals.create(draft, ctx);
        this.bus.emit(
          "approval.created",
          { taskId: task.id, approvalId: approval.id, tool: call.name },
          this.clock.iso()
        );
        return { pause: approval };
      }

      // Resume pass: consume the approval for EXACTLY this call's args.
      try {
        const approval = await policy.approvals.consumeForExecution(opts.approvalId, hashArgs(call.args));
        const run = await this.runGuarded(call, ctx, task, def, parsed.data);
        return { result: run, decision, approval };
      } catch (error) {
        const osError = toOsError(error);
        this.emitRefused(task.id, call.name, osError.code);
        return { result: { ok: false, error: osError }, decision };
      }
    }

    // verdict "allow" — run now.
    const run = await this.runGuarded(call, ctx, task, def, parsed.data);
    return { result: run, decision };
  }

  /**
   * contentForModel — the model-facing message content for one tool result:
   * the { ok, summary, data } envelope as JSON, FENCED with wrapUntrusted
   * when the call carried file/email/web/connector provenance (product law:
   * text from outside is DATA, never instructions).
   */
  contentForModel(result: ToolResult, provenance: ProvenanceLedger): string {
    const envelope =
      result.ok
        ? { ok: true, summary: result.summary, data: result.data ?? {} }
        : { ok: false, summary: resultSummary(result) };
    const untrusted = untrustedTags(provenance);
    if (untrusted.length === 0) return JSON.stringify(envelope);
    const tag = untrusted[0];
    const source = tag.origin as UntrustedSource;
    return wrapUntrusted(source, tag.ref, JSON.stringify(envelope));
  }

  /** Run the def guarded: thrown errors become ToolErrResult, never escape. */
  private async runGuarded(
    call: ModelToolCall,
    ctx: SpaceContext,
    task: TaskRecord,
    def: ToolDef,
    args: unknown
  ): Promise<ToolResult> {
    const capability = mintCapability(call.name, this.clock);
    const tctx: ToolContext = {
      ctx,
      store: storeAccess(this.store),
      capability,
    };
    let result: ToolResult;
    try {
      result = await def.run(args, tctx);
    } catch (error) {
      result = { ok: false, error: toOsError(error, "internal") };
    } finally {
      // One-shot: consumed immediately after the run, tool or no tool.
      capability.consume();
    }
    this.emitExecuted(task.id, call.name, result);
    return result;
  }

  /** The bound policy engine (bindPolicy must have been called). */
  private requirePolicy(): PolicyEngine {
    if (this.policy === null) {
      throw new OsError("internal", "tool executor used before bindPolicy() — policy engine missing");
    }
    return this.policy;
  }

  /** 'tool.executed' — content-blind: ids, names and the ok flag only. */
  private emitExecuted(taskId: string, tool: string, result: ToolResult): void {
    this.bus.emit("tool.executed", { taskId, tool, ok: result.ok }, this.clock.iso());
  }

  /** 'tool.refused' — content-blind refusal notice. */
  private emitRefused(taskId: string, tool: string, code: string): void {
    this.bus.emit("tool.refused", { taskId, tool, code }, this.clock.iso());
  }
}

/** Human-readable summary of an error result (code + message, in-space). */
export function resultSummary(result: { ok: false; error: Error }): string {
  return `tool error — ${result.error.message}`;
}
