/**
 * SelfImpulse OS — core/loop
 *
 * The agent loop that powers both engines — a durable, checkpointed
 * receive → think → act → verify → answer cycle:
 *
 *   task record → wrong-space offer (never a block) → build context →
 *   model turn (routed + failure-chained, streamed to the listener) →
 *   per tool call: zod validate → policy check → maybe PAUSE for approval →
 *   execute with a one-shot capability → fence untrusted results → repeat
 *   until text-only turn → (Desk) verify → persist sealed messages →
 *   propose memories (never cross-space) → task done.
 *
 * Durability: CheckpointRecords (sealed state envelopes) are written every
 * `checkpointEverySteps` model turns and at every approval pause; a paused
 * task resumes from its checkpoint with the approval consumed against the
 * exact arguments. Limits (steps/tool calls/time/cost) fail the task with
 * task_limit; three identical consecutive tool failures auto-stop it.
 */

import { sealJson, openJson } from "@/main/os/storage";
import type { SpaceStore, SpaceTable } from "@/main/os/storage/types";
import type { Clock } from "@/main/os/kernel/clock";
import { newId } from "@/main/os/kernel/ids";
import { OsError, WallViolationError } from "@/main/os/kernel/errors";
import type { OsLimits } from "@/main/os/kernel/config";
import type { Space, SpaceContext } from "@/main/os/kernel/space";
import type { SpaceEventBus } from "@/main/os/kernel/bus";
import { ProvenanceBuilder } from "@/main/os/policy/provenance";
import type { PolicyEngine } from "@/main/os/policy/engine";
import type { ProvenanceLedger } from "@/main/os/policy/types";
import type { MemoryService } from "@/main/os/memory/types";
import { AGENT_INFERRED_CONFIDENCE } from "@/main/os/memory";
import type { CostLedger, ModelRequest, ModelResponse, ModelRouter, ModelTurn } from "@/main/os/model/types";
import type { ModelFailureChain } from "@/main/os/model/failure";
import { classifySpace } from "@/main/os/model/sim/wrongspace";
import { extract, formatDayLabel, personLabel } from "@/main/os/model/sim/extract";
import type { ModelChatMessage, ModelToolCall } from "@/main/os/model/types";
import type {
  ApprovalRecord,
  CheckpointRecord,
  Conversation,
  MemoryRecord,
  MemoryWriteProposal,
  MemoryType,
  Message,
  TaskRecord,
  ToolTraceEvent,
} from "@/main/os/schemas/shared";
import type { SpaceKeyring } from "@/main/os/wall/keys";
import { argsBlindJson, trimSummary } from "@/main/os/tools/types";
import type { ToolResult } from "@/main/os/tools/types";
import { ContextBuilder } from "./context";
import type { ExecuteOutcome, ToolExecutor } from "./tools";
import type {
  AgentCore,
  ContextBuild,
  LoopEvent,
  LoopListener,
  RunRequest,
  RunResult,
  ToolExecutionRecord,
  Verifier,
  WrongSpaceHint,
} from "./types";

/** The model surface the loop needs (runtime wires modelLayer() here). */
export interface AgentModelDeps {
  router: ModelRouter;
  ledger: CostLedger;
  failure: ModelFailureChain;
}

/** Constructor dependencies — everything the loop owns, all injectable. */
export interface AgentLoopDeps {
  space: Space;
  store: SpaceStore;
  executor: ToolExecutor;
  policy: PolicyEngine;
  memory: MemoryService;
  model: AgentModelDeps;
  clock: Clock;
  bus: SpaceEventBus;
  limits: OsLimits;
  keyring: SpaceKeyring;
  /** Desk verification (runtime injects DeskVerifier; Home opts in later). */
  verifier?: Verifier;
}

/** Hard output ceiling handed to every model request. */
const MAX_OUTPUT_CHARS = 4000;

/** Mirrors the router's STRONG_COMPLEXITY_THRESHOLD (local to avoid the barrel). */
const STRONG_TURN_THRESHOLD = 0.66;

/** Wrong-space offers fire above this confidence (offer, never a block). */
const WRONG_SPACE_CONFIDENCE = 0.72;

/** The sealed checkpoint payload — everything needed to resume a paused task. */
interface CheckpointState {
  messages: ModelChatMessage[];
  stepIndex: number;
  taskId: string;
  counters: {
    toolCallCount: number;
    costUnits: number;
    failureSignature: string | null;
    failureCount: number;
  };
  pendingCall: ModelToolCall | null;
  run: {
    conversationId: string;
    userMessage: string;
    goal: string;
    toolRecords: ToolExecutionRecord[];
    approvalsCreated: ApprovalRecord[];
    proposedMemories: MemoryRecord[];
    wrongSpaceHint: WrongSpaceHint | null;
    persisted: { userMessage: boolean };
    lastModelTag: string | null;
  };
}

/** Mutable per-run state (checkpointed at pauses and cadence). */
interface RunState {
  task: TaskRecord;
  conversationId: string;
  userMessage: string;
  messages: ModelChatMessage[];
  stepIndex: number;
  toolCallCount: number;
  toolRecords: ToolExecutionRecord[];
  approvalsCreated: ApprovalRecord[];
  proposedMemories: MemoryRecord[];
  wrongSpaceHint: WrongSpaceHint | null;
  costUnits: number;
  startedAtMs: number;
  failureSignature: string | null;
  failureCount: number;
  userMessagePersisted: boolean;
  lastModelTag: string | null;
  build: ContextBuild | null;
  lastCheckpointId: string | null;
}

/* ------------------------------------------------------------------ */
/* Memory proposal heuristics (wall-respecting by construction)          */
/* ------------------------------------------------------------------ */

/** Memory types the Home loop may propose — never a Desk-only family. */
const HOME_PROPOSABLE: readonly MemoryType[] = ["preference", "life_fact"] as const;

/** Memory types the Desk loop may propose — never a Home-only family. */
const DESK_PROPOSABLE: readonly MemoryType[] = ["open_loop", "project", "client", "method", "technical"] as const;

/** Wording that marks a Desk message as carrying a trackable open loop. */
const DESK_TASK_WORDS = /\b(task|tasks|todo|to-?do|deadline|due|deliverable|deliverables|follow-?up|ship|shipping|sprint|ticket|board|backlog|urgent|blocker|blockers)\b/i;

/**
 * candidateMemoryProposals — the deterministic post-turn extraction pass:
 * 1–3 candidate facts from the USER message via the sim extractor, typed by
 * space (Home: preference/life_fact; Desk: open_loop on task wording), all
 * sourceKind 'agent_inferred' at the 0.6 confidence cap. The memory SERVICE
 * decides the write; off-record conversations propose nothing durable.
 */
export function candidateMemoryProposals(
  space: Space,
  userMessage: string,
  clock: Clock,
  taskId: string
): MemoryWriteProposal[] {
  const entities = extract(userMessage, space, clock);
  const proposals: MemoryWriteProposal[] = [];

  if (space === "home") {
    for (const preference of entities.preferences.slice(0, 2)) {
      proposals.push({
        type: "preference",
        content: `${preference.avoid ? "Avoids" : "Prefers"} ${preference.topic} (${preference.raw})`,
        sourceKind: "agent_inferred",
        sourceRef: `task:${taskId}`,
        sensitivity: "normal",
        confidence: AGENT_INFERRED_CONFIDENCE,
      });
    }
    if (entities.people.length > 0 && entities.dates.length > 0) {
      const who = personLabel(entities.people[0]);
      const when = formatDayLabel(entities.dates[0].iso);
      proposals.push({
        type: "life_fact",
        content: `Talk to ${who} on ${when}`,
        sourceKind: "agent_inferred",
        sourceRef: `task:${taskId}`,
        sensitivity: "normal",
        confidence: AGENT_INFERRED_CONFIDENCE,
      });
    }
  } else {
    if (DESK_TASK_WORDS.test(userMessage)) {
      const title = entities.flags.taskTitle ?? trimSummary(userMessage, 80);
      proposals.push({
        type: "open_loop",
        content: `Open loop: ${title}`,
        sourceKind: "agent_inferred",
        sourceRef: `task:${taskId}`,
        sensitivity: "normal",
        confidence: AGENT_INFERRED_CONFIDENCE,
      });
    }
  }

  // The wall, defensively: filter to the space's own proposable families.
  const allowed = space === "home" ? HOME_PROPOSABLE : DESK_PROPOSABLE;
  return proposals.filter((proposal) => allowed.includes(proposal.type)).slice(0, 3);
}

/** Refusal-class error codes that read as 'refused' (vs 'failed') records. */
const REFUSAL_CODES: readonly string[] = [
  "policy_denied",
  "not_found",
  "schema_invalid",
  "approval_mismatch",
  "approval_expired",
  "approval_required",
  "injection_blocked",
];

/** Map a tool result to the ToolExecutionRecord/trace status vocabulary. */
function toolStatusOf(result: ToolResult): ToolExecutionRecord["status"] {
  if (result.ok) return "executed";
  return REFUSAL_CODES.includes(result.error.code) ? "refused" : "failed";
}

/* ------------------------------------------------------------------ */
/* The loop                                                             */
/* ------------------------------------------------------------------ */

/**
 * AgentLoop — implements AgentCore for one space. One instance per runtime;
 * safe for concurrent tasks (all per-run state lives in RunState objects).
 */
export class AgentLoop implements AgentCore {
  readonly space: Space;

  private readonly store: SpaceStore;
  private readonly executor: ToolExecutor;
  private readonly policy: PolicyEngine;
  private readonly memory: MemoryService;
  private readonly model: AgentModelDeps;
  private readonly clock: Clock;
  private readonly bus: SpaceEventBus;
  private readonly limits: OsLimits;
  private readonly keyring: SpaceKeyring;
  private readonly verifier: Verifier | null;
  private readonly context: ContextBuilder;
  private readonly stopFlags = new Set<string>();

  private readonly tasks: SpaceTable<TaskRecord>;
  private readonly checkpoints: SpaceTable<CheckpointRecord>;
  private readonly messagesTable: SpaceTable<Message>;
  private readonly conversations: SpaceTable<Conversation>;

  constructor(deps: AgentLoopDeps) {
    this.space = deps.space;
    this.store = deps.store;
    this.executor = deps.executor;
    this.policy = deps.policy;
    this.memory = deps.memory;
    this.model = deps.model;
    this.clock = deps.clock;
    this.bus = deps.bus;
    this.limits = deps.limits;
    this.keyring = deps.keyring;
    this.verifier = deps.verifier ?? null;
    this.tasks = this.store.table<TaskRecord>("tasks");
    this.checkpoints = this.store.table<CheckpointRecord>("checkpoints");
    this.messagesTable = this.store.table<Message>("messages");
    this.conversations = this.store.table<Conversation>("conversations");
    this.context = new ContextBuilder({
      store: deps.store,
      memory: deps.memory,
      clock: deps.clock,
      keyring: deps.keyring,
      limits: deps.limits,
      executor: deps.executor,
    });
  }

  /**
   * Run one turn end-to-end. Creates the TaskRecord, offers the wrong-space
   * redirect (never blocks), builds the context, drives the model/tool loop,
   * then verifies (Desk), persists sealed messages, proposes memories and
   * completes the task. An approval need returns early with status
   * awaiting_approval and a persisted checkpoint.
   */
  async run(request: RunRequest, listener: LoopListener): Promise<RunResult> {
    if (request.ctx.space !== this.space) {
      throw new WallViolationError(this.space, request.ctx.space, "agent loop run crossed spaces");
    }

    // (1) Task record — status running, goal, budget limit.
    const at = this.clock.iso();
    const task: TaskRecord = {
      id: newId.taskId(),
      userId: request.ctx.userId,
      space: this.space,
      goal: trimSummary(request.userMessage, 120),
      status: "running",
      steps: 0,
      budgetLimitUnits: this.limits.maxTaskCostUnits,
      spentUnits: 0,
      startedAt: at,
      finishedAt: null,
      lastErrorBlind: null,
      checkpointRef: null,
      createdAt: at,
    };
    await this.tasks.put(task);
    this.bus.emit("task.started", { taskId: task.id }, at);

    const state: RunState = {
      task,
      conversationId: request.conversationId,
      userMessage: request.userMessage,
      messages: [],
      stepIndex: 0,
      toolCallCount: 0,
      toolRecords: [],
      approvalsCreated: [],
      proposedMemories: [],
      wrongSpaceHint: null,
      costUnits: 0,
      startedAtMs: this.clock.epochMs(),
      failureSignature: null,
      failureCount: 0,
      userMessagePersisted: false,
      lastModelTag: null,
      build: null,
      lastCheckpointId: null,
    };

    // First context build: profile prompt + recalled memories + manifest.
    // (Before persisting the user message — the builder replays stored turns
    // when no explicit history is handed in, and the new row must not yet
    // appear twice in the model's view.)
    state.build = await this.context.build(
      request.ctx,
      request.conversationId,
      request.userMessage,
      request.history
    );
    state.messages = [...state.build.messages];

    // The user's message exists the moment it was said — persist it sealed.
    await this.persistUserMessage(state);
    listener({ type: "turn_start", at, taskId: task.id, detail: { phase: "task_open" } });

    // (11) Wrong-space check BEFORE anything heavy — an offer, never a block.
    const guess = classifySpace(request.userMessage);
    if (guess.likelySpace !== this.space && guess.confidence > WRONG_SPACE_CONFIDENCE) {
      state.wrongSpaceHint = {
        likelySpace: guess.likelySpace,
        indicators: guess.indicators,
        confidence: guess.confidence,
      };
      listener({
        type: "wrong_space_suspected",
        at,
        taskId: task.id,
        detail: { likelySpace: guess.likelySpace, confidence: guess.confidence },
      });
      this.bus.emit(
        "wrong_space.suspected",
        { taskId: task.id, likelySpace: guess.likelySpace, confidence: guess.confidence },
        at
      );
    }

    return this.driveLoop(state, request.ctx, listener);
  }

  /**
   * The user answered a paused task's approval. Decides the approval
   * (one-shot), reloads the checkpoint, executes the pending tool call with
   * the approval consumed (approved) or records the refusal (rejected), then
   * drives the loop to its real finish with the same persistence rules.
   */
  async resolveApproval(
    ctx: SpaceContext,
    approvalId: string,
    decision: "approved" | "rejected"
  ): Promise<RunResult> {
    if (ctx.space !== this.space) {
      throw new WallViolationError(this.space, ctx.space, "resolveApproval crossed spaces");
    }
    /*
     * The contract's resolveApproval carries no listener — the caller's
     * live listener from run() is not retained across the pause. Resume
     * events go to the durable bus; loop events use the silent listener.
     */
    const listener: LoopListener = () => undefined;
    const approval = await this.policy.approvals.get(approvalId);
    if (approval === null) {
      throw new OsError("not_found", `approval ${approvalId} not found`);
    }
    if (approval.space !== this.space) {
      throw new WallViolationError(this.space, approval.space, "approval belongs to the other space");
    }
    if (approval.status !== "pending") {
      throw new OsError("bad_request", `approval ${approvalId} already decided (${approval.status})`);
    }
    if (approval.taskId === null) {
      throw new OsError("bad_request", `approval ${approvalId} has no task to resume`);
    }
    const task = await this.tasks.get(approval.taskId);
    if (task === null) {
      throw new OsError("not_found", `task ${approval.taskId} not found`);
    }
    if (task.status !== "awaiting_approval") {
      throw new OsError("bad_request", `task ${task.id} is ${task.status}, not awaiting_approval`);
    }
    const checkpointId = task.checkpointRef;
    if (checkpointId === null || checkpointId.length === 0) {
      throw new OsError("not_found", `task ${task.id} has no checkpoint to resume`);
    }
    const checkpoint = await this.checkpoints.get(checkpointId);
    if (checkpoint === null) {
      throw new OsError("not_found", `checkpoint ${checkpointId} not found`);
    }
    const restored = this.parseCheckpoint(checkpoint);
    if (restored === null || restored.taskId !== task.id) {
      throw new OsError("storage_corrupt", `checkpoint ${checkpointId} failed validation`);
    }

    // One-shot decision by the user.
    await this.policy.approvals.decide(approvalId, decision, "user");
    this.bus.emit(
      "approval.decided",
      { approvalId, decision, taskId: task.id },
      this.clock.iso()
    );

    // Reload the RunState from the sealed checkpoint.
    const state = this.restoreRunState(restored, task);
    listener({ type: "task_resumed", at: this.clock.iso(), taskId: task.id, detail: { decision } });

    // Task is running again (re-anchored budget: pause time is not work time).
    task.status = "running";
    task.checkpointRef = checkpointId;
    await this.tasks.put(task);

    const pendingCall = restored.pendingCall;
    if (pendingCall !== null) {
      if (decision === "approved") {
        // Execute with the approval consumed against the exact arguments.
        const outcome = await this.executeOne(state, ctx, pendingCall, listener, {
          approvalId,
        });
        if ("pause" in outcome) {
          // Consumed approvals never re-pause for the same call; guard anyway.
          return this.pauseForApproval(state, pendingCall, outcome.pause, listener);
        }
      } else {
        // Rejected: continue the loop with a tool refusal message.
        state.toolCallCount += 1;
        const summary = `tool '${pendingCall.name}' refused — the approval was rejected by the user`;
        state.messages.push({
          role: "tool",
          toolCallId: pendingCall.id,
          toolName: pendingCall.name,
          content: JSON.stringify({ ok: false, summary }),
        });
        state.toolRecords.push({
          tool: pendingCall.name,
          argsBlind: argsBlindJson(pendingCall.args),
          status: "refused",
          resultSummary: trimSummary(summary),
          latencyMs: 0,
          at: this.clock.iso(),
        });
        listener({
          type: "tool_denied",
          at: this.clock.iso(),
          tool: pendingCall.name,
          taskId: task.id,
          detail: { reason: "approval_rejected" },
        });
      }
    }

    // Rebuild the context from the resumed message list (no new user turn).
    state.build = await this.context.build(
      ctx,
      state.conversationId,
      state.userMessage,
      state.messages,
      { appendUserMessage: false, counters: this.countersOf(state) }
    );

    return this.driveLoop(state, ctx, listener);
  }

  /**
   * Stop button — flags the task; the loop cancels at the next step
   * boundary and marks the task stopped. True when the task exists.
   */
  async stop(taskId: string): Promise<boolean> {
    this.stopFlags.add(taskId);
    const task = await this.tasks.get(taskId);
    return task !== null;
  }

  /* ---------------------------------------------------------------- */
  /* The driving loop                                                   */
  /* ---------------------------------------------------------------- */

  /** Drive model turns until text-only, a pause, a limit or a stop. */
  private async driveLoop(state: RunState, ctx: SpaceContext, listener: LoopListener): Promise<RunResult> {
    for (;;) {
      // Stop flag — checked between steps.
      if (this.stopFlags.has(state.task.id)) {
        return this.finishStopped(state, listener);
      }

      // (12) Limits: steps / tool calls / time / cost.
      const limitReason = this.limitReasonOf(state);
      if (limitReason !== null) {
        listener({
          type: "limit_reached",
          at: this.clock.iso(),
          taskId: state.task.id,
          detail: { reason: limitReason },
        });
        return this.failTask(state, listener, "task_limit", limitReason);
      }

      if (state.build === null) {
        throw new OsError("internal", "driveLoop entered without a context build");
      }

      // (3) Model turn via the failure chain with streamed deltas.
      const response = await this.modelTurn(state, listener);

      if (response.toolCalls.length > 0) {
        let identicalFailure = false;
        for (const call of response.toolCalls) {
          if (this.stopFlags.has(state.task.id)) {
            return this.finishStopped(state, listener);
          }
          // Assistant turn announcing the call, then the call itself.
          state.messages.push({
            role: "assistant",
            content: "",
            toolCallId: call.id,
            toolName: call.name,
          });
          const outcome = await this.executeOne(state, ctx, call, listener);
          if ("pause" in outcome) {
            return this.pauseForApproval(state, call, outcome.pause, listener);
          }
          // (12b) Identical consecutive tool errors auto-stop the task.
          if (!outcome.result.ok) {
            const signature = `${call.name}:${outcome.result.error.code}`;
            if (signature === state.failureSignature) {
              state.failureCount += 1;
            } else {
              state.failureSignature = signature;
              state.failureCount = 1;
            }
            if (state.failureCount >= this.limits.identicalFailureLimit) {
              listener({
                type: "limit_reached",
                at: this.clock.iso(),
                taskId: state.task.id,
                detail: { reason: "identical consecutive tool failures" },
              });
              identicalFailure = true;
              break;
            }
          } else {
            state.failureSignature = null;
            state.failureCount = 0;
          }
        }
        if (identicalFailure) {
          return this.failTask(
            state,
            listener,
            "task_limit",
            `identical consecutive tool failures (${state.failureCount} × ${state.failureSignature ?? "unknown"})`
          );
        }
        // Cadence checkpoint between tool turns.
        if (state.stepIndex % this.limits.checkpointEverySteps === 0) {
          await this.persistCheckpoint(state, null);
        }
        continue;
      }

      // (5) Text only — the turn is finished.
      const finalText = response.text ?? "";
      return this.finishRun(state, ctx, listener, finalText);
    }
  }

  /** One routed, failure-chained model turn with streamed deltas. */
  private async modelTurn(state: RunState, listener: LoopListener): Promise<ModelResponse> {
    const complexity = this.complexityOf(state);
    const turn: ModelTurn = complexity >= STRONG_TURN_THRESHOLD ? "strong" : "fast";
    const driver = this.model.router.driverFor(turn, { taskComplexity: complexity });
    const chain = this.model.failure.withPrimary(driver);
    const request: ModelRequest = {
      space: this.space,
      system: state.build!.system,
      messages: state.messages,
      tools: state.build!.tools,
      turn,
      maxOutputChars: MAX_OUTPUT_CHARS,
    };
    listener({
      type: "turn_start",
      at: this.clock.iso(),
      taskId: state.task.id,
      detail: { step: state.stepIndex, turn },
    });
    const response = await chain.stream(request, (delta) => {
      listener({ type: "model_delta", at: this.clock.iso(), delta, taskId: state.task.id });
    });
    state.stepIndex += 1;
    state.costUnits += response.costUnits;
    state.lastModelTag = response.model;
    // Task-scoped cost accounting (the chain records task-less rows itself).
    this.model.ledger.record({
      at: this.clock.iso(),
      space: this.space,
      provider: response.provider,
      model: response.model,
      costUnits: response.costUnits,
      taskId: state.task.id,
    });
    listener({
      type: "model_done",
      at: this.clock.iso(),
      taskId: state.task.id,
      detail: { latencyMs: response.latencyMs, costUnits: response.costUnits, degraded: response.degraded },
    });
    await this.persistTaskProgress(state);
    return response;
  }

  /**
   * Execute one tool call inside the run: provenance ledger, executor call,
   * tool result message (fenced when untrusted), trace record and listener
   * events. The assistant toolCall message is pushed by the CALLER (the
   * resume path already has it from its checkpoint).
   */
  private async executeOne(
    state: RunState,
    ctx: SpaceContext,
    call: ModelToolCall,
    listener: LoopListener,
    opts: { approvalId?: string } = {}
  ): Promise<ExecuteOutcome> {
    const provenance = this.provenanceFor(state);
    const startedAt = this.clock.epochMs();
    const outcome = await this.executor.execute(call, ctx, state.task, provenance, opts);
    const latencyMs = Math.max(0, this.clock.epochMs() - startedAt);
    state.toolCallCount += 1;
    if ("pause" in outcome) return outcome;

    // (4) Tool result message — untrusted content fenced as data.
    const content = this.executor.contentForModel(outcome.result, provenance);
    state.messages.push({
      role: "tool",
      toolCallId: call.id,
      toolName: call.name,
      content,
    });

    const status = toolStatusOf(outcome.result);
    state.toolRecords.push({
      tool: call.name,
      argsBlind: argsBlindJson(call.args),
      status,
      resultSummary: trimSummary(content),
      latencyMs,
      at: this.clock.iso(),
    });

    if (outcome.result.ok) {
      listener({
        type: "tool_executed",
        at: this.clock.iso(),
        tool: call.name,
        taskId: state.task.id,
        detail: { latencyMs },
      });
    } else {
      const code = outcome.result.error.code;
      listener({
        type: code === "schema_invalid" ? "tool_validate_failed" : "tool_denied",
        at: this.clock.iso(),
        tool: call.name,
        taskId: state.task.id,
        detail: { code, latencyMs },
      });
    }
    return outcome;
  }

  /**
   * (4b) An approval was requested: persist the checkpoint (with the pending
   * call), flip the task to awaiting_approval, notify and return the partial
   * RunResult. The tool has NOT run.
   */
  private async pauseForApproval(
    state: RunState,
    call: ModelToolCall,
    approval: ApprovalRecord,
    listener: LoopListener
  ): Promise<RunResult> {
    state.approvalsCreated.push(approval);
    state.toolRecords.push({
      tool: call.name,
      argsBlind: argsBlindJson(call.args),
      status: "awaiting_approval",
      resultSummary: `awaiting user approval (${approval.id})`,
      latencyMs: 0,
      at: this.clock.iso(),
    });
    const checkpointId = await this.persistCheckpoint(state, call);

    state.task.status = "awaiting_approval";
    state.task.checkpointRef = checkpointId;
    state.task.steps = state.stepIndex;
    state.task.spentUnits = state.costUnits;
    await this.tasks.put(state.task);

    const at = this.clock.iso();
    listener({
      type: "tool_paused_for_approval",
      at,
      tool: call.name,
      taskId: state.task.id,
    });
    listener({
      type: "approval_required",
      at,
      taskId: state.task.id,
      approval: {
        id: approval.id,
        tool: approval.tool,
        previewJson: approval.previewJson,
      },
    });
    listener({ type: "task_paused", at, taskId: state.task.id, detail: { approvalId: approval.id } });
    this.bus.emit("task.awaiting_approval", { taskId: state.task.id, approvalId: approval.id }, at);

    return this.toRunResult(state, "awaiting_approval", "");
  }

  /* ---------------------------------------------------------------- */
  /* Finish paths                                                       */
  /* ---------------------------------------------------------------- */

  /** (5)–(10): verify, persist, propose, complete. */
  private async finishRun(
    state: RunState,
    ctx: SpaceContext,
    listener: LoopListener,
    finalText: string
  ): Promise<RunResult> {
    let text = finalText;

    // (6) Verification — Desk by default (findings append as Not-verified lines).
    if (this.space === "desk" && this.verifier !== null) {
      const verdict = await this.verifier.verify(this.toRunResult(state, "done", text), ctx);
      if (verdict.findings.length > 0) {
        text = `${text}\n${verdict.findings.map((finding) => `Not verified: ${finding}`).join("\n")}`;
      }
    }

    // (7) Message persistence — user + assistant, sealed.
    await this.persistTurnMessages(state, text);

    // (8) Memory proposals (the service decides; off-record writes nothing).
    await this.proposeMemories(state, listener);

    // (9) Task done + events.
    state.task.status = "done";
    state.task.steps = state.stepIndex;
    state.task.spentUnits = state.costUnits;
    state.task.finishedAt = this.clock.iso();
    await this.tasks.put(state.task);
    const at = this.clock.iso();
    this.bus.emit("task.completed", { taskId: state.task.id, steps: state.stepIndex }, at);
    listener({ type: "task_done", at, taskId: state.task.id, detail: { steps: state.stepIndex } });

    return this.toRunResult(state, "done", text);
  }

  /** Limit/failure exit: task failed with a content-blind lastError. */
  private async failTask(
    state: RunState,
    listener: LoopListener,
    code: "task_limit" | "internal",
    reason: string
  ): Promise<RunResult> {
    state.task.status = "failed";
    state.task.steps = state.stepIndex;
    state.task.spentUnits = state.costUnits;
    state.task.finishedAt = this.clock.iso();
    state.task.lastErrorBlind = `[${code}] ${reason}`.slice(0, 200);
    await this.tasks.put(state.task);
    const at = this.clock.iso();
    this.bus.emit("task.failed", { taskId: state.task.id, code }, at);
    listener({
      type: "task_failed",
      at,
      taskId: state.task.id,
      detail: { code, reason },
    });
    return this.toRunResult(state, "failed", "");
  }

  /** Stop-button exit: task stopped, flag consumed. */
  private async finishStopped(state: RunState, listener: LoopListener): Promise<RunResult> {
    this.stopFlags.delete(state.task.id);
    state.task.status = "stopped";
    state.task.steps = state.stepIndex;
    state.task.spentUnits = state.costUnits;
    state.task.finishedAt = this.clock.iso();
    await this.tasks.put(state.task);
    const at = this.clock.iso();
    this.bus.emit("task.stopped", { taskId: state.task.id }, at);
    listener({ type: "task_stopped", at, taskId: state.task.id });
    return this.toRunResult(state, "stopped", "");
  }

  /* ---------------------------------------------------------------- */
  /* Persistence helpers                                                */
  /* ---------------------------------------------------------------- */

  /** Persist the user's message sealed, exactly once per run. */
  private async persistUserMessage(state: RunState): Promise<void> {
    if (state.userMessagePersisted) return;
    const at = this.clock.iso();
    const row: Message = {
      id: newId.messageId(),
      conversationId: state.conversationId,
      role: "user",
      contentEnc: this.keyring.seal(state.userMessage),
      createdAt: at,
    };
    await this.messagesTable.put(row);
    state.userMessagePersisted = true;
    this.bus.emit("message.appended", { conversationId: state.conversationId, role: "user" }, at);
  }

  /** Persist the assistant turn (sealed) + touch the conversation. */
  private async persistTurnMessages(state: RunState, finalText: string): Promise<void> {
    await this.persistUserMessage(state);
    const at = this.clock.iso();
    const toolTrace: ToolTraceEvent[] = state.toolRecords.map((record) => ({
      tool: record.tool,
      at: record.at,
      status: record.status,
      summaryBlind: record.resultSummary,
      latencyMs: record.latencyMs,
    }));
    const row: Message = {
      id: newId.messageId(),
      conversationId: state.conversationId,
      role: "assistant",
      contentEnc: this.keyring.seal(finalText),
      createdAt: at,
      toolTrace: toolTrace.length > 0 ? toolTrace : undefined,
      modelTag: state.lastModelTag ?? undefined,
    };
    await this.messagesTable.put(row);
    this.bus.emit("message.appended", { conversationId: state.conversationId, role: "assistant" }, at);

    const conversation = await this.conversations.get(state.conversationId);
    if (conversation !== null) {
      await this.conversations.update(conversation.id, (current) => ({
        ...current,
        updatedAt: at,
        lastMessagePreview: this.keyring.seal(finalText.slice(0, 90)),
      }));
    }
  }

  /** (8) The memory proposal pass — 1–3 candidates, service decides. */
  private async proposeMemories(state: RunState, listener: LoopListener): Promise<void> {
    const conversation = await this.conversations.get(state.conversationId);
    const offRecord = (conversation?.mode ?? "chat") === "off_record";
    const proposals = candidateMemoryProposals(
      this.space,
      state.userMessage,
      this.clock,
      state.task.id
    );
    for (const proposal of proposals) {
      const write = await this.memory.proposeWrite(proposal, { offRecord });
      const at = this.clock.iso();
      listener({
        type: "memory_proposed",
        at,
        taskId: state.task.id,
        detail: { type: proposal.type, status: write.status },
      });
      this.bus.emit(
        "memory.proposed",
        { taskId: state.task.id, type: proposal.type, status: write.status },
        at
      );
      if (write.status === "written" && write.record !== undefined) {
        state.proposedMemories.push(write.record);
      }
    }
  }

  /** Persist a sealed checkpoint; returns its id. */
  private async persistCheckpoint(state: RunState, pendingCall: ModelToolCall | null): Promise<string> {
    const payload: CheckpointState = {
      messages: state.messages,
      stepIndex: state.stepIndex,
      taskId: state.task.id,
      counters: {
        toolCallCount: state.toolCallCount,
        costUnits: state.costUnits,
        failureSignature: state.failureSignature,
        failureCount: state.failureCount,
      },
      pendingCall,
      run: {
        conversationId: state.conversationId,
        userMessage: state.userMessage,
        goal: state.task.goal,
        toolRecords: state.toolRecords,
        approvalsCreated: state.approvalsCreated,
        proposedMemories: state.proposedMemories,
        wrongSpaceHint: state.wrongSpaceHint,
        persisted: { userMessage: state.userMessagePersisted },
        lastModelTag: state.lastModelTag,
      },
    };
    const record: CheckpointRecord = {
      id: newId.checkpointId(),
      taskId: state.task.id,
      space: this.space,
      stateEnc: sealJson(this.keyring, payload),
      stepIndex: state.stepIndex,
      createdAt: this.clock.iso(),
    };
    await this.checkpoints.put(record);
    state.lastCheckpointId = record.id;
    state.task.checkpointRef = record.id;
    return record.id;
  }

  /** Keep the task row's progress fields fresh after each model turn. */
  private async persistTaskProgress(state: RunState): Promise<void> {
    state.task.steps = state.stepIndex;
    state.task.spentUnits = state.costUnits;
    await this.tasks.put(state.task);
  }

  /** Open + validate a checkpoint's sealed state (null when junk). */
  private parseCheckpoint(checkpoint: CheckpointRecord): CheckpointState | null {
    if (checkpoint.space !== this.space || checkpoint.taskId.length === 0) return null;
    const value = openJson(this.keyring, checkpoint.stateEnc) as unknown;
    if (typeof value !== "object" || value === null) return null;
    const record = value as Record<string, unknown>;
    if (typeof record.taskId !== "string") return null;
    if (!Array.isArray(record.messages)) return null;
    if (typeof record.stepIndex !== "number") return null;
    if (typeof record.counters !== "object" || record.counters === null) return null;
    if (typeof record.run !== "object" || record.run === null) return null;
    return value as CheckpointState;
  }

  /** Rebuild the RunState from a validated checkpoint payload. */
  private restoreRunState(payload: CheckpointState, task: TaskRecord): RunState {
    return {
      task,
      conversationId: payload.run.conversationId,
      userMessage: payload.run.userMessage,
      messages: payload.messages.map((message) => ({ ...message })),
      stepIndex: payload.stepIndex,
      toolCallCount: payload.counters.toolCallCount,
      toolRecords: payload.run.toolRecords.map((record) => ({ ...record })),
      approvalsCreated: payload.run.approvalsCreated.map((record) => ({ ...record })),
      proposedMemories: payload.run.proposedMemories.map((record) => ({ ...record })),
      wrongSpaceHint: payload.run.wrongSpaceHint,
      costUnits: payload.counters.costUnits,
      // Re-anchored: pause wall-time is not task work time.
      startedAtMs: this.clock.epochMs(),
      failureSignature: payload.counters.failureSignature,
      failureCount: payload.counters.failureCount,
      userMessagePersisted: payload.run.persisted.userMessage,
      lastModelTag: payload.run.lastModelTag,
      build: null,
      lastCheckpointId: null,
    };
  }

  /* ---------------------------------------------------------------- */
  /* Small helpers                                                     */
  /* ---------------------------------------------------------------- */

  /** Provenance ledger for one call: the user's message + the agent's work. */
  private provenanceFor(state: RunState): ProvenanceLedger {
    const builder = new ProvenanceBuilder(this.clock);
    builder.seedWithUserMessage(state.userMessage);
    builder.addTag({ origin: "agent", ref: `loop:${state.task.id}`, at: this.clock.iso() });
    return builder.ledger();
  }

  /** Complexity heuristic: message load + tool pressure, clamped to 0..1. */
  private complexityOf(state: RunState): number {
    const messageLoad = Math.min(1, state.messages.length / 24);
    const toolLoad = Math.min(1, state.toolCallCount / Math.max(1, this.limits.maxToolCalls));
    return Math.min(1, messageLoad * 0.6 + toolLoad * 0.4);
  }

  /** Live counters for the builder's budget snapshot. */
  private countersOf(state: RunState): { steps: number; toolCalls: number; elapsedMs: number; spentUnits: number } {
    return {
      steps: state.stepIndex,
      toolCalls: state.toolCallCount,
      elapsedMs: Math.max(0, this.clock.epochMs() - state.startedAtMs),
      spentUnits: state.costUnits,
    };
  }

  /** The first limit that has been breached (null when inside budget). */
  private limitReasonOf(state: RunState): string | null {
    if (state.stepIndex >= this.limits.maxSteps) {
      return `steps ${state.stepIndex} of maxSteps ${this.limits.maxSteps}`;
    }
    if (state.toolCallCount >= this.limits.maxToolCalls) {
      return `tool calls ${state.toolCallCount} of maxToolCalls ${this.limits.maxToolCalls}`;
    }
    const elapsedMs = this.clock.epochMs() - state.startedAtMs;
    if (elapsedMs > this.limits.maxTaskMs) {
      return `elapsed ${elapsedMs}ms of maxTaskMs ${this.limits.maxTaskMs}`;
    }
    if (state.costUnits > this.limits.maxTaskCostUnits) {
      return `cost ${state.costUnits} of maxTaskCostUnits ${this.limits.maxTaskCostUnits}`;
    }
    return null;
  }

  /** Assemble the RunResult view of the current state. */
  private toRunResult(state: RunState, status: TaskRecord["status"], finalText: string): RunResult {
    return {
      taskId: state.task.id,
      status,
      finalText,
      toolRecords: [...state.toolRecords],
      proposedMemories: [...state.proposedMemories],
      approvalsCreated: [...state.approvalsCreated],
      wrongSpaceHint: state.wrongSpaceHint,
      costUnits: state.costUnits,
      steps: state.stepIndex,
    };
  }
}
