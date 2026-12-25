// runtime/runLoop.ts — the orchestrator core: one CoWorkRun per active run.
/**
 * THE composition seam where every module meets (Spec §7.5 data flow):
 *
 * ```text
 * run.started → planner.generate ──► plan.proposed
 *                     │
 *            plan review gate (C2) ── approve/reject ◄── API
 *                     ▼
 * executor.runPlan (scheduler) ──► step.* / tool.* / todo.* / checkpoint.*
 *        │  hooks.replan ──► planner.reflect + planner.replan ──► plan.replanned
 *        ▼
 * verifier.collectEvidence + grade ──► verifier.outer.grade
 *        │  (fail → ONE outer_verifier replan → re-execute → re-grade)
 *        ▼
 * synthesis (big model) ──► run.completed (+ memory facts, skill capture)
 * ```
 *
 * Everything the loop appends goes through a {@link LedgerWriter} — a
 * serialized append queue — so events from async sources (executor awaits,
 * sync planner/governance callbacks, the gateway wrapper) land in strict
 * call order with deterministic seqs. Model calls flow through
 * {@link RunScopedGateway}, which injects the runId (budget/cache
 * attribution), emits `model.*` events into THIS run's ledger, persists the
 * budget entry and ticks the economics governor.
 */

import { z } from "zod";
import type {
  Budget,
  IGateway,
  ModelCallFailure,
  ModelCallRequest,
  ModelCallResponse,
} from "../shared/gateway";
import { defaultBudget } from "../gateway";
import type { Gateway } from "../gateway";
import { contentFingerprint, stableStringify } from "../shared/json";
import { opaqueId } from "../shared/ids";
import { deferred, type Deferred } from "../shared/async";
import {
  AbortError,
  CompactionThrashError,
  EngineError,
  toEngineError,
  ValidationError,
} from "../shared/errors";
import type { Plan, PlanStep, StepStatus } from "../shared/plan";
import { planToTodoMd } from "../shared/plan";
import { RunConfigSchema, type RunConfig, type RunStatus } from "../shared/run";
import type { EventEnvelope, EventType, RunEvent } from "../events/schema";
import { EventLedger } from "../events/ledger";
import type { EventPayloadMapLookup } from "../events/ledger";
import {
  evaluatePolicy,
  PermissionGateImpl,
  policyInputFor,
  type Governance,
  type GovernanceEvents,
  type PolicyDoc,
} from "../governance";
import type { PolicyRecordData, RunRecord, StoragePorts } from "../storage/ports";
import type {
  CheckCommandRunner,
  CustomCheckContext,
  CustomCheckGrade,
  CustomCheckGrader,
  Executor,
  ExecutorEvents,
  ReplanTrigger,
  RunResult,
  StepOutcome,
  StepResultValue,
  WorkspaceJournal,
} from "../executor";
import {
  createExecutor,
  EXECUTOR_EVENT_NAMES,
  fnvDigest16,
  hydrateResults,
  InMemoryWorkspaceJournal,
  isExecutorEventName,
  projectState,
} from "../executor";
import type { ToolRegistry, PermissionChoice } from "../shared/tool";
import type {
  ContextEngine,
  ContextEvents,
  ContextInput,
  HistoryLine,
} from "../context";
import { createContextEngine, HistoryProjector, toolDigestText } from "../context";
import type { MemorySystem } from "../memory";
import { renderMemoryBlock } from "../memory";
import type { Skills } from "../skills";
import type { Verifier, OuterEvidence } from "../verifier";
import { createVerifier } from "../verifier";
import type { Economics, GovernorTickResult } from "../economics";
import type { Observability } from "../observability";
import type { Host, HostCrypto, HostTime } from "../host/types";
import type {
  Planner,
  PlannerContext,
  PlannerEvents,
  PlanPolicyCheck,
  PlanPolicyViolation,
  ReplanFailureContext,
} from "../planner";
import type { ReplanTrigger as PlannerReplanTrigger } from "../planner";
import { createPlanner } from "../planner";
import { countLines, oneLineDigest } from "../shared/text";
import type {
  EngineConfig,
  PlanEdits,
  PermissionRequest,
  RunConfigInput,
  RunEventsPage,
  RunStats,
} from "./types";
import { RunStatusTracker } from "./states";
import type { WorkspaceScratchpad } from "./scratchpad";
import type { PermissionBroker } from "./permissions";
import {
  buildDegradedAnswer,
  buildSynthesisInput,
  extractKeyFacts,
  mergeAnswerDoc,
  SYNTHESIS_SYSTEM,
  SynthesisSchema,
} from "./synthesize";
import type { BuiltinMcpSurface } from "../tools";

// ---------------------------------------------------------------------------
// Internal composition bundle
// ---------------------------------------------------------------------------

/** A parsed policy with its storage record (scope resolution data). */
export interface PolicySnapshotEntry {
  record: PolicyRecordData;
  doc: PolicyDoc;
}

/** Callbacks the composition provides to every run. */
export interface RunLoopHooks {
  /** Register/unregister the run's scoped gateway (llm.reason dispatch). */
  registerRunGateway(runId: string, gateway: IGateway): void;
  unregisterRunGateway(runId: string): void;
  /** Called once when a run settles (terminal or paused). */
  onRunSettled(runId: string, status: RunStatus): void;
}

/** Everything one run needs from the composition root. */
export interface RuntimeDeps {
  host: Host;
  storage: StoragePorts;
  config: EngineConfig;
  /** The single global gateway (transports, routing, in-memory budget ledger). */
  gateway: Gateway;
  governance: Governance;
  registry: ToolRegistry;
  mcp: BuiltinMcpSurface;
  memory: MemorySystem;
  /** Skills subsystem for a workspace root (composition caches per root). */
  skillsFor(workspaceRoot: string): Skills;
  /** Scratchpad for a workspace root (composition caches per root). */
  scratchpadFor(workspaceRoot: string): WorkspaceScratchpad;
  economics: Economics;
  observability: Observability;
  broker: PermissionBroker;
  /** Cached parsed policies (sync; refreshed by the composition on upsert). */
  policySnapshot(): readonly PolicySnapshotEntry[];
  hooks: RunLoopHooks;
}

// ---------------------------------------------------------------------------
// The serialized ledger writer
// ---------------------------------------------------------------------------

/**
 * A strict FIFO wrapper around one run's {@link EventLedger}. Every append —
 * from the awaited executor port to fire-and-forget planner callbacks — is
 * queued, so seq assignment and sink writes happen in call order regardless
 * of which async context fired first.
 */
export class LedgerWriter {
  private tail: Promise<unknown> = Promise.resolve();
  /** Appends that failed (bounded by usage; surfaced through health). */
  public readonly failures: Array<{ type: string; message: string }> = [];

  private failure: unknown = null;

  constructor(
    public readonly ledger: EventLedger,
    private readonly onFailure?: (error: unknown) => void,
  ) {}

  /** Append an event, resolving when it is durably written. */
  append<T extends EventType>(type: T, payload: EventPayloadMapLookup<T>, at?: string): Promise<RunEvent<T>> {
    if (this.failure) return Promise.reject(this.failure);
    const next = this.tail.then(() => this.ledger.append(type, payload, at));
    this.tail = next.then(
      () => undefined,
      (error) => {
        if (!this.failure) {
          this.failure = error
          this.failures.push({ type, message: error instanceof Error ? error.message : String(error) })
          try {
            this.onFailure?.(error)
          } catch {
            // The failure policy is already latched; a faulty callback cannot
            // turn the original persistence failure into an unhandled one.
          }
        }
      },
    )
    return next
  }

  /** Fire-and-forget append for sync event ports (planner/governance/context). */
  fire<T extends EventType>(type: T, payload: EventPayloadMapLookup<T>, at?: string): void {
    void this.append(type, payload, at).catch(() => {
      // append() latches the failure and invokes the run's failure policy.
    })
  }

  /** Digest helper (the ledger's 16-char stable content digest). */
  digest(value: unknown): string {
    return this.ledger.payloadDigest(value);
  }

  /** The ledger's current last seq. */
  lastSeq(): number {
    return this.ledger.stats().lastSeq ?? 0;
  }
}

// ---------------------------------------------------------------------------
// Event adapters (payload shapes are compile-time pinned to the catalog)
// ---------------------------------------------------------------------------

/** Adapter: the executor's event port → ledger appends (awaited by the executor). */
function executorEventsFor(writer: LedgerWriter): ExecutorEvents {
  // WHY .then(() => undefined): the port declares `void | Promise<void>` and
  // the executor awaits every emit — the adapter waits for the durable write
  // while discarding the typed event the ledger returns.
  const emit = <T extends EventType>(type: T, p: EventPayloadMapLookup<T>): Promise<void> =>
    writer.append(type, p).then(() => undefined);
  return {
    "step.ready": (p) => emit("step.ready", p),
    "step.dispatched": (p) => emit("step.dispatched", p),
    "step.binding_resolved": (p) => emit("step.binding_resolved", p),
    "step.tool_invoked": (p) => emit("step.tool_invoked", p),
    "step.observation": (p) => emit("step.observation", p),
    "step.checks_evaluated": (p) => emit("step.checks_evaluated", p),
    "step.outcome": (p) => emit("step.outcome", p),
    "step.retry_planned": (p) => emit("step.retry_planned", p),
    "step.awaiting_approval": (p) => emit("step.awaiting_approval", p),
    "todo.updated": (p) => emit("todo.updated", p),
    "checkpoint.created": (p) => emit("checkpoint.created", p),
    "checkpoint.restored": (p) => emit("checkpoint.restored", p),
    "tool.invoked": (p) => emit("tool.invoked", p),
    "tool.succeeded": (p) => emit("tool.succeeded", p),
    "tool.failed": (p) => emit("tool.failed", p),
    "tool.denied": (p) => emit("tool.denied", p),
    "verifier.inner": (p) => emit("verifier.inner", p),
  };
}

/** Adapter: the planner's sync event port → queued ledger appends. */
function plannerEventsFor(writer: LedgerWriter): PlannerEvents {
  return {
    depthSelected: (p) => writer.fire("plan.depth_selected", p),
    proposed: (p) => writer.fire("plan.proposed", p),
    validationFailed: (p) => writer.fire("plan.validation_failed", p),
    replanned: (p) => writer.fire("plan.replanned", p),
  };
}

/** Adapter: governance events (per-run gate) → queued ledger appends. */
function governanceEventsFor(
  writer: LedgerWriter,
  status: { requested: () => void; settled: () => void },
): GovernanceEvents {
  return {
    permissionRequested: (p) => {
      writer.fire("permission.requested", p);
      status.requested();
    },
    permissionResponded: (p) => {
      writer.fire("permission.responded", p);
      status.settled();
    },
    permissionAuto: (p) => writer.fire("permission.auto", p),
    permissionDenied: (p) => {
      writer.fire("permission.denied", p);
      status.settled();
    },
    policyEvaluated: (p) => writer.fire("policy.evaluated", p),
    injectionSuspected: (p) => writer.fire("injection.suspected", p),
    redactionApplied: (p) => writer.fire("redaction.applied", p),
  };
}

/** Adapter: context engine events → queued ledger appends. */
function contextEventsFor(writer: LedgerWriter): ContextEvents {
  return {
    assembled: (p) => writer.fire("context.assembled", p),
    compacted: (p) => writer.fire("context.compacted", p),
    budget_warning: (p) => writer.fire("context.budget_warning", p),
  };
}

// ---------------------------------------------------------------------------
// Executor-event coverage self-check
// ---------------------------------------------------------------------------

/**
 * The ledger adapter's dispatch table: every event name the executor may
 * emit, mapped to its ledger append. Kept explicit (not spread-derived) so
 * the compiler pins each payload type to the catalog.
 */
const EXECUTOR_EVENT_APPENDERS: Readonly<Record<string, (writer: LedgerWriter, payload: never) => Promise<void>>> =
  Object.freeze({
    "step.ready": (w, p) => w.append("step.ready", p).then(() => undefined),
    "step.dispatched": (w, p) => w.append("step.dispatched", p).then(() => undefined),
    "step.binding_resolved": (w, p) => w.append("step.binding_resolved", p).then(() => undefined),
    "step.tool_invoked": (w, p) => w.append("step.tool_invoked", p).then(() => undefined),
    "step.observation": (w, p) => w.append("step.observation", p).then(() => undefined),
    "step.checks_evaluated": (w, p) => w.append("step.checks_evaluated", p).then(() => undefined),
    "step.outcome": (w, p) => w.append("step.outcome", p).then(() => undefined),
    "step.retry_planned": (w, p) => w.append("step.retry_planned", p).then(() => undefined),
    "step.awaiting_approval": (w, p) => w.append("step.awaiting_approval", p).then(() => undefined),
    "todo.updated": (w, p) => w.append("todo.updated", p).then(() => undefined),
    "checkpoint.created": (w, p) => w.append("checkpoint.created", p).then(() => undefined),
    "checkpoint.restored": (w, p) => w.append("checkpoint.restored", p).then(() => undefined),
    "tool.invoked": (w, p) => w.append("tool.invoked", p).then(() => undefined),
    "tool.succeeded": (w, p) => w.append("tool.succeeded", p).then(() => undefined),
    "tool.failed": (w, p) => w.append("tool.failed", p).then(() => undefined),
    "tool.denied": (w, p) => w.append("tool.denied", p).then(() => undefined),
    "verifier.inner": (w, p) => w.append("verifier.inner", p).then(() => undefined),
  });

/**
 * Fail-fast check that the executor's declared event surface is fully
 * covered by the ledger adapter — a missing handler would silently drop
 * audit events mid-run (the executor module's docs require this check at
 * composition time; called once by `createCoWork`).
 *
 * @returns the covered event names (for diagnostics/logging).
 * @throws {ValidationError} when any executor event name lacks an appender,
 *   or the adapter declares names the executor no longer emits.
 */
export function assertExecutorEventCoverage(): readonly string[] {
  const covered = new Set(Object.keys(EXECUTOR_EVENT_APPENDERS));
  const missing = EXECUTOR_EVENT_NAMES.filter((name) => !covered.has(name));
  if (missing.length > 0) {
    throw new ValidationError(
      "runtime.executor_events_incomplete",
      `Ledger adapter is missing executor event handlers: ${missing.join(", ")}`,
      { missing },
    );
  }
  const extra = [...covered].filter(
    (name) => !isExecutorEventName(name),
  );
  if (extra.length > 0) {
    throw new ValidationError(
      "runtime.executor_events_stale",
      `Ledger adapter handles unknown executor events: ${extra.join(", ")}`,
      { extra },
    );
  }
  return EXECUTOR_EVENT_NAMES;
}

// ---------------------------------------------------------------------------
// History projection
// ---------------------------------------------------------------------------

/**
 * Fold ledger events AFTER `cutoff` into the prompt-facing history lines
 * (Spec §3.3 — the event log is the source of truth; history is a view).
 *
 * @param events - the run's events, any order (sorted defensively).
 * @param cutoff - only events with seq > cutoff project (0 = everything).
 * @param projector - the run's projector instance.
 * @returns strictly ascending history lines.
 */
export function historyFromLedger(
  events: readonly EventEnvelope[],
  cutoff: number,
  projector: HistoryProjector,
): HistoryLine[] {
  const lines: HistoryLine[] = [];
  const ordered = [...events].sort((a, b) => a.seq - b.seq);
  for (const event of ordered) {
    if (event.seq <= cutoff) continue;
    try {
      const line = projector.projectEvent({ seq: event.seq, type: event.type, payload: event.payload });
      if (line) lines.push(line);
    } catch {
      // WHY skip: a malformed payload must never break the projection; the
      // ledger already validated shapes at append time, so this is paranoia.
    }
  }
  lines.sort((a, b) => a.seq - b.seq);
  return lines;
}

// ---------------------------------------------------------------------------
// The run-scoped gateway
// ---------------------------------------------------------------------------

/** Options for {@link RunScopedGateway}. */
export interface RunScopedGatewayOptions {
  inner: Gateway;
  runId: string;
  writer: LedgerWriter;
  storage: StoragePorts;
  economics: Economics;
  time: HostTime;
  crypto: HostCrypto;
}

/**
 * An {@link IGateway} bound to ONE run: every call is tagged with the runId
 * (budget guard + cache accounting in the global gateway), then observed —
 * `model.call_started` (backdated to the call start; the routed model is
 * only known after the call resolves), `model.call_completed` /
 * `model.call_failed`, the storage budget entry, and an economics governor
 * tick whose ladder actions become `economics.*` events in this run's ledger.
 *
 * Observation failures NEVER change the call result (best-effort telemetry).
 */
export class RunScopedGateway implements IGateway {
  private readonly o: RunScopedGatewayOptions;

  constructor(options: RunScopedGatewayOptions) {
    this.o = options;
  }

  async call<Out>(
    req: ModelCallRequest<Out>,
  ): Promise<{ ok: true; response: ModelCallResponse<Out> } | { ok: false; failure: ModelCallFailure }> {
    const callId = opaqueId("call", (n) => this.o.crypto.randomBytes(n));
    const startedAt = this.o.time.nowIso();
    const result = await this.o.inner.call({ ...req, runId: this.o.runId });
    try {
      await this.observe(callId, startedAt, req, result);
    } catch {
      // Telemetry must never fail a model call; the writer's failure list
      // records the cause for health checks.
    }
    return result;
  }

  /** Emit model events, persist the budget entry, tick the governor. */
  private async observe<Out>(
    callId: string,
    startedAt: string,
    req: ModelCallRequest<Out>,
    result: { ok: true; response: ModelCallResponse<Out> } | { ok: false; failure: ModelCallFailure },
  ): Promise<void> {
    if (result.ok) {
      const r = result.response;
      await this.o.writer.append(
        "model.call_started",
        {
          callId,
          modelClass: req.modelClass,
          task: req.task,
          model: r.model,
          provider: r.provider,
          ...(req.cacheGroup !== undefined ? { cacheGroup: req.cacheGroup } : {}),
        },
        startedAt,
      );
      await this.o.writer.append("model.call_completed", {
        callId,
        model: r.model,
        provider: r.provider,
        attempts: Math.max(1, r.attempts),
        durationMs: r.durationMs,
        inputTokens: r.usage.inputTokens,
        outputTokens: r.usage.outputTokens,
        cachedInputTokens: r.usage.cachedInputTokens,
        costUsd: r.usage.costUsd,
        warnings: [...r.warnings],
        promptDigest: contentFingerprint(req.messages),
      });
      await this.o.storage.budget.append({
        runId: this.o.runId,
        at: this.o.time.nowIso(),
        task: req.task,
        modelClass: req.modelClass,
        model: r.model,
        provider: r.provider,
        inputTokens: r.usage.inputTokens,
        cachedInputTokens: r.usage.cachedInputTokens,
        outputTokens: r.usage.outputTokens,
        costUsd: r.usage.costUsd,
      });
      const tick = await this.o.economics.tick(this.o.runId);
      await this.emitEconomics(tick);
    } else {
      const f = result.failure;
      await this.o.writer.append("model.call_failed", {
        callId,
        kind: f.kind,
        message: oneLineDigest(f.message, 400),
        attempts: f.kind === "provider_error" ? Math.max(0, f.attempts) : 0,
      });
    }
  }

  /** Map governor tick actions to `economics.*` ledger events. */
  private async emitEconomics(tick: GovernorTickResult): Promise<void> {
    for (const action of tick.actions) {
      if (action.kind === "cache_ratio_emitted" && tick.cache) {
        await this.o.writer.append("economics.cache_ratio", {
          cached: tick.cache.cached,
          total: tick.cache.total,
          ratio: tick.cache.ratio,
        });
      } else if (action.kind === "degraded_l1") {
        await this.o.writer.append("economics.degraded", { action: "route_small_only", reason: action.detail });
      } else if (action.kind === "degraded_l2") {
        await this.o.writer.append("economics.degraded", { action: "planning_fast_depth", reason: action.detail });
      } else if (action.kind === "budget_exceeded") {
        await this.o.writer.append("economics.budget_exceeded", {
          spentUsd: tick.spentUsd,
          maxCostUsd: tick.maxCostUsd,
          spentTokens: tick.spentTokens,
          maxTokens: tick.maxTokens,
        });
      }
    }
  }

  // -- IGateway passthrough (global state, run-keyed where applicable) --------

  budget(runId: string) {
    return this.o.inner.budget(runId);
  }
  setBudget(runId: string, budget: Budget) {
    this.o.inner.setBudget(runId, budget);
  }
  routing() {
    return this.o.inner.routing();
  }
  setRouting(rules: ReturnType<Gateway["routing"]>) {
    this.o.inner.setRouting(rules);
  }
  providers() {
    return this.o.inner.providers();
  }
  cacheHitRate(runId: string) {
    return this.o.inner.cacheHitRate(runId);
  }
  recordUsage(entry: Parameters<Gateway["recordUsage"]>[0]) {
    this.o.inner.recordUsage(entry);
  }
}

// ---------------------------------------------------------------------------
// Prompts + pure helpers
// ---------------------------------------------------------------------------

/** The immutable system prompt head (Spec §3.3: nothing volatile up front). */
const RUN_SYSTEM_PROMPT = [
  "You are Work, an enterprise agent that plans, acts on a workspace, and",
  "verifies its own output. One goal, one linear context. Externalize state to",
  "the scratchpad (.co-work/runs/<runId>/): todo.md is the living plan,",
  "notes.md holds running facts. Prefer read-only exploration (explore.*,",
  "llm.reason) before mutating tools. Every claim in a final answer must cite",
  "the step and artifact that produced it.",
].join("\n");

/** The custom-check grader's system prompt (small model, rubric scoring). */
const CUSTOM_GRADE_SYSTEM =
  "You grade one acceptance check for an agent step. Score the observation " +
  "against the rubric sentence. Output ONLY JSON: " +
  '{"passed": boolean, "score": 0..1, "notes": string}.';

const CustomGradeSchema = z.object({
  passed: z.boolean(),
  score: z.number().min(0).max(1),
  notes: z.string().max(500).optional(),
});

/** Resolve + validate a RunConfig from API input and engine defaults. */
export function resolveRunConfig(deps: RuntimeDeps, input: RunConfigInput): RunConfig {
  if (!input || typeof input.goal !== "string" || input.goal.trim().length === 0) {
    throw new ValidationError("runtime.run_config", "goal must be a non-empty string");
  }
  const workspaceRoot = input.workspaceRoot ?? deps.config.defaultWorkspaceRoot;
  const principal = input.principal ?? deps.config.principal.id;
  const parsed = RunConfigSchema.safeParse({ ...input, workspaceRoot, principal });
  if (!parsed.success) {
    throw new ValidationError(
      "runtime.run_config",
      `Invalid run config: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
      { issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })) },
    );
  }
  return parsed.data;
}

/** Merge engine defaults + run config into a full gateway budget. */
export function resolveBudget(deps: RuntimeDeps, config: RunConfig): Budget {
  const base = defaultBudget();
  return {
    maxCostUsd: config.budget?.maxCostUsd ?? deps.config.budgets?.maxCostUsd ?? base.maxCostUsd,
    maxTokens: config.budget?.maxTokens ?? deps.config.budgets?.maxTokens ?? base.maxTokens,
    warnAtRatio: config.budget?.warnAtRatio ?? deps.config.budgets?.warnAtRatio ?? base.warnAtRatio,
  };
}

/** Count step statuses for stats + the run.completed payload. */
export function countStepStats(plan: Plan): {
  total: number;
  done: number;
  failed: number;
  skipped: number;
  running: number;
} {
  let done = 0;
  let failed = 0;
  let skipped = 0;
  let running = 0;
  for (const step of plan.steps) {
    if (step.status === "done") done += 1;
    else if (step.status === "failed") failed += 1;
    else if (step.status === "skipped") skipped += 1;
    else if (step.status === "running" || step.status === "ready") running += 1;
  }
  return { total: plan.steps.length, done, failed, skipped, running };
}

/** Clip text to at most `max` sentences (memory records must be atomic). */
function clipSentences(text: string, max: number): string {
  const parts = text.split(/(?<=[.!?])\s+/);
  return parts.slice(0, max).join(" ").slice(0, 400);
}

/** Map an executor replan trigger to the planner's input shape. */
function mapTrigger(trigger: ReplanTrigger): {
  plannerTrigger: PlannerReplanTrigger;
  failureContext?: ReplanFailureContext;
  hint: string;
} {
  switch (trigger.kind) {
    case "check_failed":
      return {
        plannerTrigger: "check_failed",
        failureContext: { stepId: trigger.stepId, checkId: trigger.failedCheckIds[0] },
        hint: trigger.reflection,
      };
    case "tool_failed":
      // The shared delta vocabulary has no tool_failed trigger; the failure
      // family trigger is check_failed with the tool error in context.
      return {
        plannerTrigger: "check_failed",
        failureContext: { stepId: trigger.stepId, error: trigger.error },
        hint: trigger.reflection,
      };
    case "stale_plan":
      return { plannerTrigger: "stale_plan", hint: trigger.note };
    case "user_input":
      return { plannerTrigger: "user_input", hint: trigger.note };
    case "outer_verifier":
      return { plannerTrigger: "outer_verifier", hint: trigger.notes };
    case "budget":
      return { plannerTrigger: "budget", hint: trigger.summary };
    case "manual":
      return { plannerTrigger: "manual", hint: trigger.note };
  }
}

// ---------------------------------------------------------------------------
// Plan approval decisions + preloaded state
// ---------------------------------------------------------------------------

/** What the approval deferred resolves with. */
type PlanDecision =
  | { kind: "approve"; plan: Plan; editsDigest?: string }
  | { kind: "reject"; feedback: string }
  | { kind: "aborted" };

/**
 * How long the plan review gate waits for a person before the run pauses.
 * The plan stays in the run's scratchpad/ledger, so approving after a resume
 * loses nothing - the run just stops occupying a live slot while it waits.
 */
export const PLAN_APPROVAL_TIMEOUT_MS = 10 * 60_000;

/**
 * Race `work` against a bounded wait. The timer is always cleared; when the
 * deadline wins, `onTimeout` runs and its result becomes the outcome.
 */
export async function raceWithTimeout<T>(
  work: Promise<T>,
  timeoutMs: number,
  onTimeout: () => T | Promise<T>,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve, reject) => {
    timer = setTimeout(() => {
      Promise.resolve()
        .then(onTimeout)
        .then(resolve, reject);
    }, timeoutMs);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Preloaded state for resume/fork entries. */
export interface PreloadedRunState {
  ledger: EventLedger;
  plan: Plan | null;
  history: HistoryLine[];
  compactionAttempts: number;
  replansUsed: number;
  initialResults?: ReadonlyMap<string, StepResultValue>;
  journalPaths: readonly string[];
  forkGoalPatch?: string;
  recordStatus: RunStatus;
}

/** How the orchestrate loop enters the pipeline. */
type RunEntry = "fresh" | "resume" | "fork";

// ---------------------------------------------------------------------------
// CoWorkRun
// ---------------------------------------------------------------------------

/**
 * One active run: the ledger, the run-scoped wiring, and the orchestration
 * loop. Public methods are the RunHandle's backing implementation — all
 * defensive (unknown ids, wrong statuses → typed errors, never raw throws).
 */
export class CoWorkRun {
  public readonly runId: string;
  public goal: string;
  private readonly deps: RuntimeDeps;
  private readonly config: RunConfig;
  private readonly record: RunRecord;
  private readonly ledger: EventLedger;
  private readonly writer: LedgerWriter;
  private readonly tracker: RunStatusTracker;
  private readonly runGateway: RunScopedGateway;
  private readonly gate: PermissionGateImpl;
  private readonly planner: Planner;
  private readonly executor: Executor;
  private readonly contextEngine: ContextEngine;
  private readonly verifier: Verifier;
  private readonly journal: WorkspaceJournal;
  private readonly entry: RunEntry;
  private readonly historyProjector = new HistoryProjector();
  private readonly unsubscribeLedger: () => void;

  private controller = new AbortController();
  private readonly scratchpad: WorkspaceScratchpad;
  private readonly skills: Skills;
  private readonly forkGoalPatch: string | undefined;
  private history: HistoryLine[] = [];
  private plan: Plan | null = null;
  private outcomes: StepOutcome[] = [];
  private initialResults: ReadonlyMap<string, StepResultValue> | undefined;
  private replansUsed = 0;
  private compactionAttempts = 0;
  private memoryBlock = "";
  private skillsBlock = "";
  private todoMd = "";
  private grade: { passed: boolean; score: number } | null = null;
  private finalAnswer: string | null = null;
  private approvalWait: { deferred: Deferred<PlanDecision>; plan: Plan } | null = null;
  private pendingPermissionCount = 0;
  private pauseIntent: { kind: "pause" | "interrupt"; reason: string } | null = null;
  private settled = false;
  private loopPromise: Promise<void> = Promise.resolve();

  private constructor(init: {
    deps: RuntimeDeps;
    runId: string;
    config: RunConfig;
    record: RunRecord;
    ledger: EventLedger;
    entry: RunEntry;
    preloaded?: PreloadedRunState;
  }) {
    this.deps = init.deps;
    this.runId = init.runId;
    this.config = init.config;
    this.record = init.record;
    this.goal = init.preloaded?.forkGoalPatch ?? init.record.goal;
    this.forkGoalPatch = init.preloaded?.forkGoalPatch;
    this.entry = init.entry;
    this.ledger = init.ledger;
    this.writer = new LedgerWriter(this.ledger, () => {
      this.controller.abort()
      void this.failPersistence()
    })
    this.journal = new InMemoryWorkspaceJournal();
    this.scratchpad = init.deps.scratchpadFor(init.config.workspaceRoot);
    this.skills = init.deps.skillsFor(init.config.workspaceRoot);
    this.unsubscribeLedger = this.ledger.subscribe((event) => this.onEventAppended(event));

    // Tracker: fresh runs start queued; resume/fork rebase onto `planning`
    // (the run.resumed event the caller appends marks the new trajectory).
    this.tracker = new RunStatusTracker({
      runId: this.runId,
      status: init.entry === "fresh" ? "queued" : (init.preloaded?.recordStatus ?? "queued"),
      sink: {
        onTransition: (payload) => {
          this.writer.fire("run.status_changed", payload);
        },
        persist: (status) =>
          this.deps.storage.runs.setStatus(this.runId, status, this.statusPatch(status)),
      },
      nowIso: () => this.deps.host.time.nowIso(),
    });
    if (init.entry !== "fresh") {
      this.tracker.rebase("planning");
    }

    // Run-scoped model gateway (budget attribution + model.* events + economics).
    this.runGateway = new RunScopedGateway({
      inner: init.deps.gateway,
      runId: this.runId,
      writer: this.writer,
      storage: init.deps.storage,
      economics: init.deps.economics,
      time: init.deps.host.time,
      crypto: init.deps.host.crypto,
    });

    // Per-run permission gate: the GLOBAL policy engine + session rules, but
    // events land in THIS run's ledger and the global broker serves humans.
    this.gate = new PermissionGateImpl({
      policyEngine: init.deps.governance.policyEngine,
      sessionRules: init.deps.governance.sessionRules,
      approvals: init.deps.storage.approvals,
      redaction: init.deps.governance.redaction,
      crypto: init.deps.host.crypto,
      time: init.deps.host.time,
      events: governanceEventsFor(this.writer, {
        requested: () => {
          this.pendingPermissionCount += 1;
          if (this.tracker.status !== "awaiting_permission") {
            this.tracker.to("awaiting_permission", "permission requested");
          }
        },
        settled: () => {
          this.pendingPermissionCount = Math.max(0, this.pendingPermissionCount - 1);
          if (this.pendingPermissionCount === 0 && this.tracker.status === "awaiting_permission") {
            this.tracker.to("executing", "permission resolved");
          }
        },
      }),
      userPrompt: init.deps.broker,
      principalResolver: () => init.deps.config.principal,
    });

    // Per-run planner over the run gateway + ledger-wired events.
    this.planner = createPlanner({
      gateway: this.runGateway,
      events: plannerEventsFor(this.writer),
      clock: () => init.deps.host.time.nowIso(),
      registry: init.deps.registry,
      policyCheck: this.makePolicyCheck(),
    });

    // Per-run executor (fail-closed seams replaced with wired ports).
    this.executor = createExecutor({
      runId: this.runId,
      workspaceRoot: this.config.workspaceRoot,
      principal: this.config.principal,
      registry: init.deps.registry,
      gate: this.gate,
      gateway: this.runGateway,
      artifacts: init.deps.storage.artifacts,
      checkpoints: init.deps.storage.checkpoints,
      approvals: init.deps.storage.approvals,
      fs: init.deps.host.fs,
      clock: () => init.deps.host.time.nowIso(),
      events: executorEventsFor(this.writer),
      config: {
        maxParallel: this.config.maxParallel,
        maxReplans: this.config.maxReplans,
        shellTimeoutMs: this.config.shellTimeoutMs,
      },
      commands: this.makeCommandRunner(),
      grader: this.makeGrader(),
      journal: this.journal,
      newCheckpointId: () => opaqueId("ckpt", (n) => init.deps.host.crypto.randomBytes(n)),
    });

    // Per-run context engine + verifier (events + gateway run-scoped).
    this.contextEngine = createContextEngine({
      gateway: this.runGateway,
      clock: () => init.deps.host.time.nowIso(),
      events: contextEventsFor(this.writer),
    });
    this.verifier = createVerifier({
      gateway: this.runGateway,
      fs: init.deps.host.fs,
      memory: init.deps.storage.memory,
      runs: init.deps.storage.runs,
      clock: init.deps.host.time,
      events: {
        onOuterGrade: (p) => {
          this.writer.fire("verifier.outer.grade", p);
        },
      },
      eventReader: {
        readRange: (runId, from, to) => init.deps.storage.events.readRange(runId, from, to),
      },
    });

    // Preloaded state (resume/fork).
    if (init.preloaded) {
      this.plan = init.preloaded.plan;
      this.history = [...init.preloaded.history];
      this.compactionAttempts = init.preloaded.compactionAttempts;
      this.replansUsed = init.preloaded.replansUsed;
      this.initialResults = init.preloaded.initialResults;
      this.journal.recordMany(init.preloaded.journalPaths);
    }
  }

  /** Patch object for status persistence (endedAt on terminal states). */
  private statusPatch(status: RunStatus): { endedAt?: string } {
    if (status === "completed" || status === "failed" || status === "interrupted") {
      return { endedAt: this.deps.host.time.nowIso() };
    }
    return {};
  }

  // ------------------------------------------------------------------
  // Factories
  // ------------------------------------------------------------------

  /**
   * Create and start a fresh run: scratchpad bootstrap, run record, ledger,
   * `run.started`, budget, then the orchestration loop in the background.
   */
  static async startFresh(deps: RuntimeDeps, input: RunConfigInput): Promise<CoWorkRun> {
    const config = resolveRunConfig(deps, input);
    const runId = opaqueId("run", (n) => deps.host.crypto.randomBytes(n));
    await deps.scratchpadFor(config.workspaceRoot).ensure(runId);
    const now = deps.host.time.nowIso();
    const record: RunRecord = {
      runId,
      goal: config.goal,
      workspaceRoot: config.workspaceRoot,
      principal: config.principal,
      status: "queued",
      mode: config.mode,
      configJson: stableStringify({ ...config, budget: resolveBudget(deps, config) }),
      createdAt: now,
      updatedAt: now,
      endedAt: null,
      answer: null,
      failure: null,
      costUsd: 0,
      parentRunId: null,
    };
    await deps.storage.runs.upsert(record);
    const run = new CoWorkRun({
      deps,
      runId,
      config,
      record,
      ledger: new EventLedger(runId, deps.host.crypto, deps.storage.events.sinkFor(runId)),
      entry: "fresh",
    });
    // Budget BEFORE the first call; registration BEFORE kickoff.
    deps.gateway.setBudget(runId, resolveBudget(deps, config));
    deps.hooks.registerRunGateway(runId, run.runGateway);
    await run.writer.append("run.started", {
      goal: run.goal,
      // SAFETY: RunConfig is a plain JSON document; the payload wants a record.
      config: config as unknown as Record<string, unknown>,
      workspaceRoot: config.workspaceRoot,
      principal: config.principal,
    });
    await run.note("system", `run started — goal: ${run.goal}`);
    run.kickoff();
    return run;
  }

  /**
   * Reactivate a run from preloaded state (resume/fork): the ledger is
   * already loaded; emit `run.resumed`, set the remaining budget, and enter
   * the loop at the execution phase.
   */
  static async startPreloaded(
    deps: RuntimeDeps,
    init: {
      runId: string;
      config: RunConfig;
      record: RunRecord;
      entry: "resume" | "fork";
      preloaded: PreloadedRunState;
    },
  ): Promise<CoWorkRun> {
    const run = new CoWorkRun({
      deps,
      runId: init.runId,
      config: init.config,
      record: init.record,
      ledger: init.preloaded.ledger,
      entry: init.entry,
      preloaded: init.preloaded,
    });
    // Remaining budget: original caps minus what storage already booked —
    // the gateway's in-memory ledger starts at zero after a restart.
    const budget = resolveBudget(deps, init.config);
    const spent = await deps.storage.budget.totals(init.runId);
    deps.gateway.setBudget(init.runId, {
      maxCostUsd: Math.max(0.01, budget.maxCostUsd - spent.costUsd),
      maxTokens: Math.max(1000, budget.maxTokens - (spent.inputTokens + spent.outputTokens)),
      warnAtRatio: budget.warnAtRatio,
    });
    deps.hooks.registerRunGateway(init.runId, run.runGateway);
    await deps.storage.runs.setStatus(init.runId, "planning", {});
    await run.writer.append("run.resumed", { atEventSeq: run.writer.lastSeq() });
    run.kickoff();
    return run;
  }

  /** Start (or restart) the orchestration loop, detached from the caller. */
  private kickoff(): void {
    this.loopPromise = this.orchestrate().catch(async (error) => {
      // The orchestrate catch-all should have handled everything; this is a
      // last-resort guard so no run can die silently.
      await this.failRunSafe(error);
    });
  }

  /** Await loop completion (tests / graceful shutdown). */
  done(): Promise<void> {
    return this.loopPromise;
  }

  // ------------------------------------------------------------------
  // The loop
  // ------------------------------------------------------------------

  private async orchestrate(): Promise<void> {
    try {
      if (this.entry === "fork" && this.forkGoalPatch !== undefined && this.plan) {
        // Forked with a goal patch: one user_input replan before executing.
        const ok = await this.replanForTrigger(
          { kind: "user_input", note: `forked goal — was: ${this.record.goal}` },
          { adoptTodo: true },
        );
        if (!ok) return;
      }
      if (this.entry === "fresh" || !this.plan) {
        // Fresh runs — and resumes of runs that never proposed a plan — go
        // through the full pipeline (plan → review gate).
        const planned = await this.phasePlan();
        if (planned !== "done") return;
        const gated = await this.phaseGate();
        if (gated !== "done") return;
      }
      for (let pass = 0; ; pass++) {
        const executed = await this.phaseExecute();
        if (executed !== "done") return;
        const verdict = await this.phaseVerify(pass);
        if (verdict === "done") {
          await this.finalize();
          return;
        }
        if (verdict !== "repair") return;
      }
    } catch (error) {
      if (error instanceof AbortError) {
        await this.handleAbort();
        return;
      }
      if (error instanceof CompactionThrashError) {
        // Spec §3.3 anti-thrash: stop and ask, never loop.
        await this.pauseForUser(
          "context compaction cannot keep the run under the window — narrow the goal or raise the budget",
        );
        await this.handleAbort();
        return;
      }
      const engineError = toEngineError(error);
      await this.failRun(engineError.code, engineError.message, { details: engineError.details });
    }
  }

  /** True when an abort was requested between phases (loop exits cleanly). */
  private abortRequested(): boolean {
    return this.controller.signal.aborted;
  }

  /** Phase A: planning (context tick → planner.generate → todo render). */
  private async phasePlan(): Promise<"done" | "failed" | "paused" | "interrupted"> {
    if (this.abortRequested()) return await this.settleAborted();
    this.tracker.to("planning", "planner engaged");
    await this.contextTick();
    const context = await this.buildPlannerContext();
    const result = await this.planner.generate({ goal: this.goal, context, mode: this.config.mode });
    if (this.abortRequested()) return await this.settleAborted();
    if (!result.ok) {
      await this.failRun(result.failure.code, result.failure.message, {
        details: { stage: result.failure.stage, ...(result.failure.detail ?? {}) },
      });
      return "failed";
    }
    this.plan = result.plan;
    this.todoMd = await this.writeTodoFromPlan(result.plan, "planner");
    return "done";
  }

  /** Phase B: the plan review gate (Spec §4.2 C2). */
  private async phaseGate(): Promise<"done" | "failed" | "paused" | "interrupted"> {
    if (this.abortRequested()) return await this.settleAborted();
    const plan = this.plan;
    if (!plan) {
      await this.failRun("runtime.no_plan", "plan review reached without a plan");
      return "failed";
    }
    if (!this.needsApproval(plan)) {
      await this.writer.append("plan.approved", {
        by: `auto:${this.config.autoApprove}`,
        autoApproved: true,
      });
      this.tracker.to("executing", `auto-approved (${this.config.autoApprove})`);
      return "done";
    }
    const decision = await this.waitForApproval(plan);
    if (decision.kind === "aborted") return await this.settleAborted();
    if (decision.kind === "reject") {
      await this.writer.append("plan.rejected", { feedback: decision.feedback });
      this.tracker.to("planning", "plan rejected — replanning with user feedback");
      const ok = await this.replanForTrigger(
        { kind: "user_input", note: `user rejected the proposed plan: ${decision.feedback}` },
        { adoptTodo: true },
      );
      if (!ok) return "failed";
      return await this.phaseGate();
    }
    this.plan = decision.plan;
    await this.writer.append("plan.approved", {
      by: this.deps.config.principal.label,
      autoApproved: false,
      ...(decision.editsDigest !== undefined ? { editsDigest: decision.editsDigest } : {}),
    });
    this.todoMd = await this.writeTodoFromPlan(decision.plan, "planner");
    this.tracker.to("executing", "plan approved");
    return "done";
  }

  /** Does this plan require explicit human approval? */
  private needsApproval(plan: Plan): boolean {
    if (this.config.autoApprove === "never") return true;
    if (this.config.autoApprove === "all") return false;
    if (plan.steps.some((s) => s.riskLevel === "high")) return true;
    return plan.openQuestions.length > 0;
  }

  /**
   * Wait on the approval deferred, racing the abort signal and a bounded
   * deadline. A plan nobody reviews must never park the run forever: at the
   * deadline the run pauses (honestly, with a reason a person can act on)
   * instead of holding the loop and a concurrency slot open indefinitely.
   */
  private async waitForApproval(plan: Plan): Promise<PlanDecision> {
    const gate = deferred<PlanDecision>();
    this.approvalWait = { deferred: gate, plan };
    this.tracker.to("awaiting_plan_approval", "plan review gate");
    const abort = new Promise<{ kind: "aborted" }>((resolve) => {
      const onAbort = (): void => resolve({ kind: "aborted" });
      if (this.controller.signal.aborted) onAbort();
      else this.controller.signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      return await raceWithTimeout(
        Promise.race([gate.promise, abort]),
        PLAN_APPROVAL_TIMEOUT_MS,
        async () => {
          await this.pauseForUser(
            "the plan was not reviewed in time - approve or reject it, then resume the run",
          );
          return { kind: "aborted" as const };
        },
      );
    } finally {
      this.approvalWait = null;
    }
  }

  /** Phase C: execution through the scheduler. */
  private async phaseExecute(): Promise<"done" | "failed" | "paused" | "interrupted"> {
    if (!this.plan) {
      await this.failRun("runtime.no_plan", "execution reached without a plan");
      return "failed";
    }
    // Rehydrate $ref binding results from the ledger before every pass so
    // repaired/resumed plans bind against previously-done steps.
    this.initialResults = await this.rehydrateResults();
    try {
      const result: RunResult = await this.executor.runPlan(this.plan, {
        replan: (trigger) => this.replanHook(trigger),
        onStatus: (status) => {
          if (status === "planning") this.tracker.to("planning", "executor replanning");
          else this.tracker.to("executing", "executor resumed");
        },
        signal: this.controller.signal,
        initialResults: this.initialResults,
      });
      this.plan = result.plan;
      this.outcomes = result.outcomes;
      if (result.kind === "complete") {
        this.tracker.to("executing", "all steps settled");
        return "done";
      }
      if (this.pauseIntent) {
        await this.handleAbort();
        return "paused";
      }
      if (result.reason?.includes("replan budget")) {
        await this.pauseForUser(
          `replan budget exhausted (${this.config.maxReplans}) with failed steps — edit todo.md, narrow the goal, or resume to continue`,
        );
        await this.handleAbort();
        return "paused";
      }
      await this.failRun("executor.failed_steps", result.reason ?? "steps failed", {
        details: { failedStepIds: result.failedStepIds ?? [] },
      });
      return "failed";
    } catch (error) {
      if (error instanceof AbortError) {
        await this.handleAbort();
        return this.pauseIntent?.kind === "pause" ? "paused" : "interrupted";
      }
      throw error;
    }
  }

  /** Rebuild the $ref binding map from the ledger projection. */
  private async rehydrateResults(): Promise<ReadonlyMap<string, StepResultValue>> {
    const projection = projectState(
      this.ledger.all().map((e) => ({ type: e.type, seq: e.seq, payload: e.payload })),
    );
    const { results } = await hydrateResults(projection.resultRefs, this.deps.storage.artifacts);
    return results;
  }

  /** The executor's replan hook: budget guard → reflect → replan → validate. */
  private async replanHook(trigger: ReplanTrigger): Promise<Plan | null> {
    if (this.replansUsed >= this.config.maxReplans) {
      await this.pauseForUser(
        `replan budget exhausted (${this.config.maxReplans}) — the run is paused for a decision`,
      );
      return null;
    }
    const ok = await this.replanForTrigger(trigger, { adoptTodo: false });
    return ok ? this.plan : null;
  }

  /**
   * Run one reflection-driven replan (shared by the executor hook, the plan
   * review gate, the outer verifier and fork goal patches).
   */
  private async replanForTrigger(trigger: ReplanTrigger, opts: { adoptTodo: boolean }): Promise<boolean> {
    if (!this.plan) return false;
    const mapped = mapTrigger(trigger);
    // Reflect (small model) for failure triggers; deterministic hint otherwise.
    const reflection = await this.reflectOn(trigger, mapped.hint);
    await this.contextTick();
    const context = await this.buildPlannerContext();
    const result = await this.planner.replan({
      plan: this.plan,
      trigger: mapped.plannerTrigger,
      ...(mapped.failureContext !== undefined ? { failureContext: mapped.failureContext } : {}),
      reflection,
      goal: this.goal,
      context,
    });
    if (!result.ok) {
      await this.emitError("planner.replan_failed", result.failure.message, {
        details: { stage: result.failure.stage, trigger: mapped.plannerTrigger },
      });
      return false;
    }
    const validation = this.planner.validate(result.plan);
    if (!validation.ok) {
      await this.emitError("planner.replan_invalid", "replanned plan failed validation", {
        details: { errors: validation.errors.map((e) => e.code) },
      });
      return false;
    }
    this.plan = result.plan;
    this.replansUsed += 1;
    if (opts.adoptTodo) {
      this.todoMd = await this.writeTodoFromPlan(result.plan, "planner");
    }
    return true;
  }

  /** Reflect on a failed step (LLM, small tier) with a deterministic fallback. */
  private async reflectOn(trigger: ReplanTrigger, fallback: string): Promise<string> {
    if (trigger.kind !== "check_failed" && trigger.kind !== "tool_failed") {
      return fallback;
    }
    const plan = this.plan;
    if (!plan) return fallback;
    const step = plan.steps.find((s) => s.id === trigger.stepId);
    if (!step) return fallback;
    try {
      return await this.planner.reflect({
        stepId: trigger.stepId,
        ...(trigger.kind === "check_failed"
          ? { check: step.checks.find((c) => c.id === trigger.failedCheckIds[0]) }
          : { error: trigger.error }),
        plan,
      });
    } catch {
      return fallback; // reflect has its own fallback; this is belt-and-braces
    }
  }

  /** Phase D: verify → synthesize → grade (one repair round allowed). */
  private async phaseVerify(pass: number): Promise<"done" | "repair" | "failed" | "paused" | "interrupted"> {
    if (!this.plan) return "failed";
    if (this.abortRequested()) return await this.settleAborted();
    this.tracker.to("verifying", "outer verifier horizon");
    await this.contextTick();
    try {
      const evidence = await this.verifier.collectEvidence({
        workspaceRoot: this.config.workspaceRoot,
        plan: this.plan,
        touchedPaths: this.journal.list(),
        events: this.ledger.all().map((e) => ({ type: e.type, seq: e.seq, payload: e.payload })),
        signal: this.controller.signal,
      });
      const answerDoc = await this.synthesizeAnswer(evidence);
      const outcome = await this.verifier.grade({
        goal: this.goal,
        plan: this.plan,
        evidence,
        answer: answerDoc,
        runId: this.runId,
        signal: this.controller.signal,
      });
      this.grade = { passed: outcome.passed, score: outcome.score };
      if (outcome.passed) {
        this.finalAnswer = answerDoc;
        return "done";
      }
      if (pass === 0 && outcome.suggestedFix && this.replansUsed < this.config.maxReplans) {
        const ok = await this.replanForTrigger(
          { kind: "outer_verifier", notes: outcome.suggestedFix, score: outcome.score },
          { adoptTodo: true },
        );
        if (ok) {
          // No-op guard (design review): a repair delta that leaves zero
          // actionable steps cannot change the outcome — re-entering the
          // executor would just re-verify the same state and burn budget.
          const actionable = this.plan.steps.some(
            (st) => st.status === "pending" || st.status === "ready",
          );
          if (actionable) return "repair";
          await this.emitError(
            "verifier.noop_repair",
            "repair replan produced no actionable steps — the grade stands (one fix-forward per run, Spec §5.4)",
            { details: { revision: this.plan.revision, steps: this.plan.steps.length } },
          );
        }
      }
      await this.recordFailureLesson(outcome.notes);
      await this.failRun("verifier.outer_failed", outcome.notes, {
        details: { score: outcome.score, evidence: outcome.evidence.slice(0, 10) },
      });
      return "failed";
    } catch (error) {
      if (error instanceof AbortError) {
        await this.handleAbort();
        return this.pauseIntent?.kind === "pause" ? "paused" : "interrupted";
      }
      throw error;
    }
  }

  /** The big-model synthesis call (draft answer with evidence citations). */
  private async synthesizeAnswer(evidence: OuterEvidence): Promise<string> {
    const user = buildSynthesisInput({
      goal: this.goal,
      plan: this.plan!,
      outcomes: this.outcomes,
      evidence,
    });
    const result = await this.runGateway.call({
      modelClass: "big",
      task: "synthesize",
      messages: [
        { role: "system", content: SYNTHESIS_SYSTEM },
        { role: "user", content: user },
      ],
      schema: SynthesisSchema,
      temperature: 0.2,
      maxTokens: 2000,
      cacheGroup: "runtime-synthesize",
      note: `synthesize:${this.runId}`,
    });
    if (!result.ok) {
      // Degraded synthesis: a deterministic digest beats a dead run.
      await this.emitError("runtime.synthesis_failed", result.failure.message, {});
      return buildDegradedAnswer(this.goal, this.outcomes);
    }
    return mergeAnswerDoc(result.response.output);
  }

  /** Phase E: finalize a successful run. */
  private async finalize(): Promise<void> {
    const totals = await this.deps.storage.budget.totals(this.runId);
    const steps = countStepStats(this.plan!);
    this.tracker.to("completed", "verified and synthesized");
    await this.writer.append("run.completed", {
      answer: this.finalAnswer ?? "",
      steps: { total: steps.total, done: steps.done, failed: steps.failed, skipped: steps.skipped },
      costUsd: totals.costUsd,
      tokens: {
        input: totals.inputTokens,
        output: totals.outputTokens,
        cached: totals.cachedInputTokens,
      },
      ...(this.grade ? { grade: { passed: this.grade.passed, score: this.grade.score } } : {}),
    });
    await this.tracker.flushPersistence().catch((error) => {
      console.warn('[cowork] completed-status mirror requires ledger recovery:', error)
    })
    await this.deps.storage.runs.setStatus(this.runId, "completed", {
      endedAt: this.deps.host.time.nowIso(),
      answer: this.finalAnswer,
      costUsd: totals.costUsd,
    });
    // Memory facts on success (local extraction — no model call, Spec §7.5.6).
    const facts = extractKeyFacts(this.finalAnswer ?? "");
    for (const fact of facts) {
      try {
        const rec = await this.deps.memory.record({
          kind: "fact",
          content: fact,
          scope: "workspace",
          runId: this.runId,
        });
        await this.writer.append("memory.recorded", {
          recordId: rec.id,
          kind: rec.kind,
          scope: rec.scope,
          contentDigest: this.writer.digest(rec.content),
        });
      } catch {
        // Non-atomic facts are skipped — never fail a completed run for memory.
      }
    }
    // Skill capture: fire-and-forget, errors logged not thrown (Spec §5.2).
    void this.captureSkills().catch(async (error) => {
      await this.emitError(
        "skills.capture_failed",
        error instanceof Error ? error.message : String(error),
        {},
      );
    });
    this.settle("completed");
  }

  /** Post-run skill capture (U2 flywheel). */
  private async captureSkills(): Promise<void> {
    const succeeded = this.grade?.passed ?? true;
    if (!succeeded) return;
    const events = this.ledger.all();
    const actions: string[] = [];
    for (const ev of events) {
      if (ev.type !== "step.tool_invoked") continue;
      const payload = ev.payload as { stepId?: string; tool?: string };
      actions.push(`${payload.stepId ?? "?"} ${payload.tool ?? "?"}`);
    }
    const traceSummary = events
      .slice(-60)
      .map((e) => `#${e.seq} ${e.type}`)
      .join("\n")
      .slice(0, 6000);
    const candidates = await this.skills.maybeCapture({
      runId: this.runId,
      goal: this.goal,
      traceSummary,
      actionSequence: actions,
      succeeded,
    });
    for (const candidate of candidates) {
      const proposed = await this.skills.propose(candidate);
      await this.writer.append("skill.proposed", {
        skill: proposed.name,
        provenance: {
          runId: this.runId,
          ...(candidate.provenance.eventIds ? { eventIds: candidate.provenance.eventIds } : {}),
        },
      });
    }
  }

  /** Record the failure lesson (memory write path of the verifier loop). */
  private async recordFailureLesson(notes: string): Promise<void> {
    try {
      const content = clipSentences(`Outer verifier failed (score ${this.grade?.score ?? 0}): ${notes}`, 2);
      const rec = await this.deps.memory.recordLesson({
        content,
        scope: "workspace",
        runId: this.runId,
      });
      await this.writer.append("memory.recorded", {
        recordId: rec.id,
        kind: rec.kind,
        scope: rec.scope,
        contentDigest: this.writer.digest(rec.content),
      });
    } catch {
      // Lesson recording is best-effort; the failure itself is already recorded.
    }
  }

  // ------------------------------------------------------------------
  // Context + planner context assembly
  // ------------------------------------------------------------------

  /** One context-engine turn: compaction watch + budget bands (Spec §3.3). */
  private async contextTick(): Promise<void> {
    try {
      const input: ContextInput = {
        systemPrompt: RUN_SYSTEM_PROMPT,
        toolDigest: toolDigestText(this.deps.registry.digest()),
        memoryBlock: this.memoryBlock,
        skillsBlock: this.skillsBlock,
        history: this.history,
        todoMd: this.todoMd,
        runConfig: this.config,
        runId: this.runId,
        seq: this.writer.lastSeq(),
      };
      const result = await this.contextEngine.tick(
        input,
        { compactionAttempts: this.compactionAttempts },
        { signal: this.controller.signal },
      );
      this.compactionAttempts = result.nextAttempts;
      if (result.compacted && result.nextHistory && result.compaction) {
        this.history = [...result.nextHistory];
        // The summary text also lands as a system note so RESUME can rebuild
        // the history projection from the ledger alone (context.compacted
        // carries only the digest).
        const summary = result.compaction.summaryLine?.text ?? "(compaction summary unavailable)";
        await this.note(
          "system",
          `context compacted through #${result.compaction.cutoffEventSeq ?? 0}: ${summary}`,
        );
      }
    } catch (error) {
      if (error instanceof CompactionThrashError) throw error;
      // A context tick failure degrades (no compaction this turn); the error
      // is visible in the trace, the run continues with the current history.
      await this.emitError(
        "runtime.context_tick_failed",
        error instanceof Error ? error.message : String(error),
        {},
      );
    }
  }

  /** Assemble the planner context (memory, skills, recent events, todo). */
  private async buildPlannerContext(): Promise<PlannerContext> {
    const memoryLines = await this.deps.memory.retrieve(this.goal, undefined, 5);
    await this.writer.append("memory.retrieved", {
      queryDigest: this.writer.digest(this.goal),
      topK: 5,
      returned: memoryLines.length,
    });
    this.memoryBlock = renderMemoryBlock(memoryLines);
    const skillMatches = await this.skills.match(this.goal, 3);
    for (const match of skillMatches) {
      await this.writer.append("skill.matched", { skill: match.name, score: match.score });
    }
    this.skillsBlock = this.skills.promptBlock(skillMatches);
    const todo = await this.scratchpad.readTodo(this.runId);
    this.todoMd = todo.content;
    return {
      goal: this.goal,
      workspaceRoot: this.config.workspaceRoot,
      memoryDigest: memoryLines.map((line) => ({ kind: line.kind, content: line.content })),
      skillsDigest: skillMatches.map((m) => ({ name: m.name, description: m.description, score: m.score })),
      recentEvents: this.recentEventLines(20),
      todoMd: todo.content,
    };
  }

  /** Compact `#seq type subject` lines for the planner context. */
  private recentEventLines(limit: number): string[] {
    const events = this.ledger.all().slice(-limit);
    const lines: string[] = [];
    for (const ev of events) {
      const subject = this.eventSubject(ev);
      lines.push(`#${ev.seq.toString().padStart(6, "0")} ${ev.type}${subject ? ` ${subject}` : ""}`);
    }
    return lines;
  }

  /** One-word subject extracted from a payload (step id / tool / goal). */
  private eventSubject(event: EventEnvelope): string {
    const payload = event.payload as Record<string, unknown> | null;
    if (!payload || typeof payload !== "object") return "";
    for (const key of ["stepId", "tool", "skill", "questionId", "callId"]) {
      const value = payload[key];
      if (typeof value === "string" && value.length > 0) return value;
    }
    return "";
  }

  /** Ledger listener: incremental history projection (post-compaction safe). */
  private onEventAppended(event: RunEvent): void {
    try {
      const line = this.historyProjector.projectEvent({
        seq: event.seq,
        type: event.type,
        payload: event.payload,
      });
      if (!line) return;
      const last = this.history[this.history.length - 1];
      // Guard the append-only invariant: post-compaction lines always exceed
      // the projection's tail; anything older was already summarized away.
      if (last && line.seq <= last.seq) return;
      this.history.push(line);
    } catch {
      // Paranoia: malformed payloads were rejected at append time.
    }
  }

  // ------------------------------------------------------------------
  // Fail / pause / interrupt plumbing
  // ------------------------------------------------------------------

  /** Terminal failure path. */
  private async failRun(
    code: string,
    message: string,
    extra?: { details?: Record<string, unknown> },
  ): Promise<void> {
    if (this.tracker.finished || this.settled) return;
    const clipped = oneLineDigest(message, 500);
    this.tracker.to("failed", clipped);
    await this.writer.append("run.failed", {
      code,
      message: clipped,
      ...(extra?.details !== undefined ? { details: extra.details } : {}),
    });
    await this.tracker.flushPersistence().catch((error) => {
      console.warn('[cowork] failed-status mirror requires ledger recovery:', error)
    })
    await this.deps.storage.runs.setStatus(this.runId, "failed", {
      endedAt: this.deps.host.time.nowIso(),
      failure: clipped,
    });
    this.settle("failed");
  }

  /** The ledger is poisoned: stop work and make the run record fail closed. */
  private async failPersistence(): Promise<void> {
    if (this.settled) return
    const message = 'Work event persistence failed; the run was stopped to preserve ledger integrity.'
    try {
      await this.deps.storage.runs.setStatus(this.runId, 'failed', {
        endedAt: this.deps.host.time.nowIso(),
        failure: message
      })
    } catch {
      // The verified ledger remains the recovery authority; startup will not
      // resume a run whose terminal event could not be committed.
    }
    this.settle('failed')
  }

  /** Last-resort failure (loop crash guard). */
  private async failRunSafe(error: unknown): Promise<void> {
    const engineError = toEngineError(error);
    try {
      await this.failRun(engineError.code, engineError.message, { details: engineError.details });
    } catch {
      // Nothing left to do — the record's status mirror is best-effort.
    }
  }

  /** Settle an abort that fired between phases. */
  private async settleAborted(): Promise<"paused" | "interrupted"> {
    await this.handleAbort();
    return this.pauseIntent?.kind === "pause" ? "paused" : "interrupted";
  }

  /** Mark the pause intent + abort the controller (idempotent). */
  private async pauseForUser(reason: string): Promise<void> {
    await this.note("system", reason);
    this.pauseIntent = { kind: "pause", reason };
    this.controller.abort();
  }

  /** Apply the pause/interrupt intent: transitions + events + cleanup. */
  private async handleAbort(): Promise<void> {
    if (this.settled || this.tracker.finished) return;
    const intent = this.pauseIntent ?? { kind: "interrupt" as const, reason: "interrupted by user" };
    if (intent.kind === "pause") {
      this.tracker.to("paused", intent.reason);
      await this.writer.append("run.paused", { reason: intent.reason });
      await this.tracker.flushPersistence().catch((error) => {
        console.warn('[cowork] paused-status mirror requires ledger recovery:', error)
      })
      this.settle("paused");
    } else {
      this.tracker.to("interrupted", intent.reason);
      await this.writer.append("run.interrupted", { reason: intent.reason });
      await this.tracker.flushPersistence().catch((error) => {
        console.warn('[cowork] interrupted-status mirror requires ledger recovery:', error)
      })
      this.settle("interrupted");
    }
  }

  /** Terminal/paused cleanup: session expiry, prompts, registry hooks. */
  private settle(status: RunStatus): void {
    if (this.settled) return;
    this.settled = true;
    try {
      this.gate.expireSession(this.runId);
    } catch {
      // Session expiry is best-effort.
    }
    this.deps.broker.abandonRun(this.runId);
    this.deps.hooks.unregisterRunGateway(this.runId);
    if (status !== "paused") {
      this.unsubscribeLedger();
      this.scratchpad.forgetTodoBaseline(this.runId);
    }
    this.deps.hooks.onRunSettled(this.runId, status);
  }

  /** Append an `error.raised` event (visible, never fatal by itself). */
  private async emitError(
    code: string,
    message: string,
    extra: { details?: Record<string, unknown>; surface?: string },
  ): Promise<void> {
    await this.writer.append("error.raised", {
      code,
      message: oneLineDigest(message, 400),
      ...(extra.details !== undefined ? { details: extra.details } : {}),
      ...(extra.surface !== undefined ? { surface: extra.surface } : {}),
    });
  }

  /** Append a note (scratchpad + `note.appended` event). */
  private async note(source: "user" | "agent" | "system", text: string): Promise<void> {
    const payload = await this.scratchpad.appendNote(this.runId, source, text, (v) =>
      this.writer.digest(v),
    );
    await this.writer.append("note.appended", payload);
  }

  /** Write todo.md + emit `todo.updated` (planner/restore triggers). */
  private async writeTodoFromPlan(plan: Plan, trigger: "planner" | "restore"): Promise<string> {
    const content = planToTodoMd(plan);
    await this.scratchpad.writeTodo(this.runId, content, trigger);
    await this.writer.append("todo.updated", {
      path: this.scratchpad.todoPath(this.runId),
      contentDigest: fnvDigest16(content),
      lines: countLines(content),
      trigger,
    });
    return content;
  }

  // ------------------------------------------------------------------
  // Per-run capability ports
  // ------------------------------------------------------------------

  /**
   * The planner's policy pre-check: evaluate each step's action+args through
   * the cached policy ruleset with a synthetic PolicyInput (Spec §6.4: fail
   * at planning time, not at step 7 of 10). Synchronous per the port
   * contract — the ruleset is a snapshot the composition refreshes on
   * upserts; the gate remains the enforcement point at execution time.
   */
  private makePolicyCheck(): PlanPolicyCheck {
    return {
      evaluate: (plan: Plan): { violations: PlanPolicyViolation[] } => {
        const entries = this.deps.policySnapshot();
        const violations: PlanPolicyViolation[] = [];
        for (const step of plan.steps) {
          const violation = this.evaluateStepPolicy(entries, step);
          if (violation) violations.push(violation);
        }
        return { violations };
      },
    };
  }

  /** One step's policy evaluation (sync, over the cached snapshot). */
  private evaluateStepPolicy(
    entries: readonly PolicySnapshotEntry[],
    step: PlanStep,
  ): PlanPolicyViolation | null {
    const input = policyInputFor({
      tool: step.action,
      risk: step.riskLevel,
      args: step.args,
      workspaceRoot: this.config.workspaceRoot,
      principal: this.deps.config.principal,
    });
    for (const { record, doc } of entries) {
      if (record.scope === "workspace" && record.workspaceRoot && record.workspaceRoot !== this.config.workspaceRoot) {
        continue;
      }
      // SAFETY: evaluatePolicy is the exported pure evaluator; every cached
      // doc parsed successfully at snapshot time (broken policies are skipped).
      const result = evaluatePolicy(doc, input);
      if (result.decision === "deny") {
        return {
          code: "policy.denied_tool",
          message: `policy rule ${result.ruleId ?? "(unknown)"} forbids ${step.action} (step ${step.id})`,
          stepId: step.id,
        };
      }
    }
    return null;
  }

  /**
   * The check-command runner: every spawn passes the policy engine first
   * (fail-closed — plan-authored commands are model output, untrusted by
   * construction), then host.process.spawn with a bounded capture.
   */
  private makeCommandRunner(): CheckCommandRunner {
    const principal = this.deps.config.principal;
    const workspaceRoot = this.config.workspaceRoot;
    return {
      run: async (command, cwd, timeoutMs) => {
        const input = policyInputFor({
          tool: "shell.run",
          risk: "medium",
          args: { command },
          workspaceRoot,
          principal,
        });
        const verdict = await this.deps.governance.policyEngine.evaluate(input);
        if (verdict.decision === "deny") {
          return { code: null, stdout: "", stderr: `policy denied: ${verdict.ruleId ?? "(unknown rule)"}` };
        }
        const spawned = await this.deps.host.process.spawn({
          command,
          cwd,
          timeoutMs,
          maxOutputBytes: 64 * 1024,
        });
        if (!spawned.ok) {
          return { code: null, stdout: "", stderr: `spawn failed: ${spawned.message}` };
        }
        return { code: spawned.result.code, stdout: spawned.result.stdout, stderr: spawned.result.stderr };
      },
    };
  }

  /** The custom-check grader: small model, task `grade`, fail-closed. */
  private makeGrader(): CustomCheckGrader {
    return {
      grade: async (rubric: string, ctx: CustomCheckContext): Promise<CustomCheckGrade> => {
        const user = [
          `Rubric: ${rubric}`,
          `Step: ${ctx.stepId}`,
          `Observation digest: ${ctx.digest}`,
          ctx.resultRef ? `Full output artifact: ${ctx.resultRef}` : "No artifact ref.",
          "Score the observation against the rubric. Output ONLY the JSON.",
        ].join("\n");
        const result = await this.runGateway.call({
          modelClass: "small",
          task: "grade",
          messages: [
            { role: "system", content: CUSTOM_GRADE_SYSTEM },
            { role: "user", content: user },
          ],
          schema: CustomGradeSchema,
          temperature: 0,
          maxTokens: 300,
          note: "executor.checks.custom",
        });
        if (!result.ok) {
          return { passed: false, score: 0, notes: `grader unavailable (${result.failure.kind})` };
        }
        const out = result.response.output;
        return {
          passed: out.passed && out.score >= 0.5,
          score: out.score,
          ...(out.notes !== undefined ? { notes: out.notes } : {}),
        };
      },
    };
  }

  // ------------------------------------------------------------------
  // Public control surface (RunHandle backing)
  // ------------------------------------------------------------------

  /** Current status (storage is the source of truth; tracker is the live view). */
  async status(): Promise<RunStatus> {
    const record = await this.deps.storage.runs.get(this.runId);
    return record?.status ?? this.tracker.status;
  }

  /** Live stats. */
  async stats(): Promise<RunStats> {
    const [record, totals] = await Promise.all([
      this.deps.storage.runs.get(this.runId),
      this.deps.storage.budget.totals(this.runId),
    ]);
    const steps = this.plan
      ? countStepStats(this.plan)
      : { total: 0, done: 0, failed: 0, skipped: 0, running: 0 };
    return {
      runId: this.runId,
      status: record?.status ?? this.tracker.status,
      mode: this.config.mode,
      stepStats: steps,
      replansUsed: this.replansUsed,
      costUsd: totals.costUsd,
      tokens: { input: totals.inputTokens, output: totals.outputTokens, cached: totals.cachedInputTokens },
      events: this.ledger.stats().count,
      ...(this.grade ? { grade: { passed: this.grade.passed, score: this.grade.score } } : {}),
      createdAt: this.record.createdAt,
      updatedAt: record?.updatedAt ?? this.record.updatedAt,
    };
  }

  /** Events after a cursor (this object's ledger holds the full history). */
  async events(afterSeq = 0): Promise<RunEventsPage> {
    const stats = this.ledger.stats();
    // SAFETY: RunEvent structurally extends EventEnvelope; copying drops the
    // readonly view into the DTO shape the API promises.
    const events: EventEnvelope[] = this.ledger.after(afterSeq).map((e) => ({ ...e }));
    return { events, lastSeq: stats.lastSeq ?? 0 };
  }

  /** Subscribe to live events (the service bridges this to socket.io). */
  subscribe(listener: (event: EventEnvelope) => void): () => void {
    return this.ledger.subscribe(listener);
  }

  /** Interrupt the run (terminal; continue via the API's durable resume). */
  async interrupt(reason = "interrupted by user"): Promise<void> {
    if (this.tracker.finished) {
      throw new EngineError("runtime.run_finished", `Run ${this.runId} is already ${this.tracker.status}`, {
        runId: this.runId,
        status: this.tracker.status,
      });
    }
    if (this.settled) {
      // Paused with the loop idle: apply the transition directly.
      this.settled = false;
      this.pauseIntent = { kind: "interrupt", reason };
      await this.handleAbort();
      return;
    }
    this.pauseIntent = { kind: "interrupt", reason };
    this.controller.abort();
    if (this.approvalWait && !this.approvalWait.deferred.settled) {
      this.approvalWait.deferred.resolve({ kind: "aborted" });
    }
    await this.done();
  }

  /** Pause the run (resumable; live state kept in memory + ledger). */
  async pause(reason = "paused by user"): Promise<void> {
    if (this.tracker.finished) {
      throw new EngineError("runtime.run_finished", `Run ${this.runId} is already ${this.tracker.status}`, {
        runId: this.runId,
        status: this.tracker.status,
      });
    }
    if (this.settled) return; // already paused — idempotent
    this.pauseIntent = { kind: "pause", reason };
    this.controller.abort();
    if (this.approvalWait && !this.approvalWait.deferred.settled) {
      this.approvalWait.deferred.resolve({ kind: "aborted" });
    }
    await this.done();
  }

  /** Governor-initiated pause (economics L3 rung) — fire-and-forget safe. */
  pauseFromGovernor(reason: string): void {
    if (this.tracker.finished) return;
    this.pauseIntent = { kind: "pause", reason };
    this.controller.abort();
    if (this.approvalWait && !this.approvalWait.deferred.settled) {
      this.approvalWait.deferred.resolve({ kind: "aborted" });
    }
  }

  /** User-facing notification (economics notifyUser action + run notes). */
  async notify(message: string): Promise<void> {
    if (this.tracker.finished) return;
    await this.note("system", message);
  }

  /** True when the run is live and paused (the cheap live-resume path). */
  canLiveResume(): boolean {
    return this.tracker.status === "paused";
  }

  /** Live resume: restart the loop from the in-memory state. */
  async liveResume(): Promise<void> {
    if (!this.canLiveResume()) {
      throw new EngineError(
        "runtime.not_paused",
        `Run ${this.runId} is ${this.tracker.status}; only paused runs resume live`,
        { runId: this.runId, status: this.tracker.status },
      );
    }
    this.pauseIntent = null;
    this.settled = false;
    this.controller = new AbortController();
    this.tracker.to("executing", "live resume");
    this.deps.hooks.registerRunGateway(this.runId, this.runGateway);
    this.kickoff();
  }

  /** Approve the pending plan (optionally with edits; validates before settling). */
  async approvePlan(edits?: PlanEdits): Promise<void> {
    const wait = this.approvalWait;
    if (!wait || wait.deferred.settled) {
      throw new EngineError(
        "runtime.no_plan_awaiting_approval",
        `Run ${this.runId} has no plan awaiting approval (status: ${this.tracker.status})`,
        { runId: this.runId, status: this.tracker.status },
      );
    }
    let plan = wait.plan;
    let editsDigest: string | undefined;
    if (
      edits &&
      (edits.steps !== undefined || edits.assumptions !== undefined || edits.openQuestions !== undefined)
    ) {
      plan = {
        ...wait.plan,
        ...(edits.assumptions !== undefined ? { assumptions: edits.assumptions } : {}),
        ...(edits.openQuestions !== undefined ? { openQuestions: edits.openQuestions } : {}),
        ...(edits.steps !== undefined ? { steps: edits.steps } : {}),
      };
      const validation = this.planner.validate(plan);
      if (!validation.ok) {
        throw new ValidationError(
          "runtime.plan_edits_invalid",
          `Edited plan failed validation: ${validation.errors.map((e) => e.message).join("; ")}`,
          { errors: validation.errors.map((e) => e.code) },
        );
      }
      editsDigest = this.writer.digest(edits);
    }
    wait.deferred.resolve({ kind: "approve", plan, ...(editsDigest !== undefined ? { editsDigest } : {}) });
  }

  /** Reject the pending plan with feedback (feeds a user_input replan). */
  async rejectPlan(feedback: string): Promise<void> {
    if (typeof feedback !== "string" || feedback.trim().length === 0) {
      throw new ValidationError("runtime.reject_feedback", "rejection feedback must be a non-empty string");
    }
    const wait = this.approvalWait;
    if (!wait || wait.deferred.settled) {
      throw new EngineError(
        "runtime.no_plan_awaiting_approval",
        `Run ${this.runId} has no plan awaiting approval (status: ${this.tracker.status})`,
        { runId: this.runId, status: this.tracker.status },
      );
    }
    wait.deferred.resolve({ kind: "reject", feedback });
  }

  /** Answer a permission question for this run (broker round trip). */
  respondPermission(questionId: string, choice: PermissionChoice): void {
    this.deps.broker.respond(questionId, choice);
  }

  /** Pending permission questions for this run. */
  async pendingPermissions(): Promise<PermissionRequest[]> {
    return this.deps.broker.pendingFor(this.runId);
  }

  /** Checkpoints recorded for this run (restore list UI; no file content). */
  async checkpoints(): Promise<import("./types").CheckpointSummary[]> {
    const rows = await this.deps.storage.checkpoints.listByRun(this.runId);
    return rows.map(({ content, ...rest }) => {
      void content;
      return rest;
    });
  }

  /** One-click restore (Spec §4.2): write a checkpoint back into the workspace. */
  async restoreCheckpoint(checkpointId: string): Promise<import("./types").CheckpointRestoreOutcome> {
    if (!checkpointId || typeof checkpointId !== "string") {
      throw new ValidationError("runtime.checkpoint_id", "checkpointId must be a non-empty string");
    }
    const result = await this.executor.restoreCheckpoint(checkpointId);
    return {
      ok: result.ok,
      checkpointId: result.checkpointId,
      filesRestored: result.filesRestored,
      skipped: result.skipped.map((s) => ({ path: s.path, reason: s.reason })),
    };
  }

  /** The final answer (completed runs), else null. */
  async answer(): Promise<string | null> {
    if (this.finalAnswer !== null) return this.finalAnswer;
    const record = await this.deps.storage.runs.get(this.runId);
    return record?.answer ?? null;
  }

  /** The run's journal (evidence collection plumbing). */
  get workspaceJournal(): WorkspaceJournal {
    return this.journal;
  }

  /** The run's workspace root (composition plumbing: MCP connect, caches). */
  get workspaceRoot(): string {
    return this.config.workspaceRoot;
  }

  /** The run's ledger (replay/fork plumbing; read-only by convention). */
  get eventLedger(): EventLedger {
    return this.ledger;
  }

  /** The run's plan (replay/fork plumbing). */
  get currentPlan(): Plan | null {
    return this.plan;
  }

  /** Step statuses right now (replay/fork plumbing). */
  stepStatuses(): Map<string, StepStatus> {
    const out = new Map<string, StepStatus>();
    for (const step of this.plan?.steps ?? []) out.set(step.id, step.status);
    return out;
  }
}
