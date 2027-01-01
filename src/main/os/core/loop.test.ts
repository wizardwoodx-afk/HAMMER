/**
 * Agent loop + runtime tests — the durable loop driven by the deterministic
 * sim brain over isolated testStore vaults. Covers: the full run (tool call,
 * sealed messages, task + memory persistence), the approval pause and both
 * resolveApproval outcomes, the wrong-space offer, off-record memory rules,
 * limit enforcement, unknown/schema-invalid tools, untrusted fencing, the
 * Desk verifier + Not-verified lines, stop, identical-failure auto-stop and
 * checkpoint cadence. Mock tools record their calls; fixedClock pins time.
 */

import { describe, expect, it, vi } from "vitest";
import { rmSync } from "node:fs";
import { z } from "zod";
import { fixedClock } from "@/main/os/kernel/clock";
import type { Clock } from "@/main/os/kernel/clock";
import { osConfig, type OsLimits } from "@/main/os/kernel/config";
import { newId, newTraceId } from "@/main/os/kernel/ids";
import { OsError, WallViolationError } from "@/main/os/kernel/errors";
import type { Space, SpaceContext } from "@/main/os/kernel/space";
import { SpaceEventBus } from "@/main/os/kernel/bus";
import { CostLedgerImpl } from "@/main/os/model/budget";
import { ModelFailureChain } from "@/main/os/model/failure";
import { createSimDriver } from "@/main/os/model/sim";
import type {
  ModelDriver,
  ModelRequest,
  ModelResponse,
  ModelRouter,
  ModelToolCall,
} from "@/main/os/model/types";
import { memoryFor, type MemoryServiceImpl } from "@/main/os/memory";
import { PolicyEngine } from "@/main/os/policy/engine";
import { ToolPolicyRegistry } from "@/main/os/policy/registry";
import type { PolicyLevel, ProvenanceLedger } from "@/main/os/policy/types";
import { testStore } from "@/main/os/storage";
import type { SpaceStore } from "@/main/os/storage/types";
import { keyringFor } from "@/main/os/wall/keys";
import type { SpaceKeyring } from "@/main/os/wall/keys";
import type { ToolContext, ToolDef, ToolResult } from "@/main/os/tools/types";
import { registerDeskTools } from "@/main/os/tools/desk";
import { registerHomeTools } from "@/main/os/tools/home";
import { seedDesk } from "@/main/os/seeds/desk";
import type {
  ApprovalRecord,
  AuditEntry,
  Conversation,
  MemoryRecord,
  TaskRecord,
} from "@/main/os/schemas/shared";
import { AgentLoop } from "./loop";
import { ContextBuilder, zodShapeToParameters } from "./context";
import { ToolExecutor } from "./tools";
import { DeskVerifier } from "./verify";
import { bootOnce, buildRuntime, homeRuntime, resetRuntimesForTests } from "./runtime";
import type { LoopEvent, LoopListener, RunResult } from "./types";

/* ------------------------------------------------------------------ */
/* Harness                                                             */
/* ------------------------------------------------------------------ */

/** One mock tool invocation as recorded by the test tool. */
interface MockCall {
  tool: string;
  args: Record<string, unknown>;
  token: string;
}

/** Everything one test needs, wired exactly like buildRuntime (test-flavoured). */
interface Harness {
  space: Space;
  store: SpaceStore;
  clock: Clock;
  memory: MemoryServiceImpl;
  executor: ToolExecutor;
  policy: PolicyEngine;
  loop: AgentLoop;
  bus: SpaceEventBus;
  keyring: SpaceKeyring;
  limits: OsLimits;
  ctx: SpaceContext;
}

/** Harness options: injected clock, limit overrides, tools, scripted model. */
interface HarnessOpts {
  clock?: Clock;
  limits?: Partial<OsLimits>;
  tools?: readonly ToolDef[];
  driver?: ModelDriver;
}

/** A deterministic stand-in model driver replaying a fixed response script. */
function scriptedDriver(script: readonly ModelResponse[]): ModelDriver {
  let index = 0;
  const pick = (): ModelResponse => {
    const current = script[Math.min(index, script.length - 1)];
    index += 1;
    return current;
  };
  return {
    id: "scripted",
    modelTag: "scripted-v1",
    available: () => true,
    async complete(): Promise<ModelResponse> {
      return pick();
    },
    async stream(_request: ModelRequest, onDelta: (delta: string) => void): Promise<ModelResponse> {
      const response = pick();
      if (response.text !== null) onDelta(response.text);
      return response;
    },
  };
}

/** Build one isolated harness: testStore + fixed clock + sim-driven loop. */
async function buildHarness(space: Space, opts: HarnessOpts = {}): Promise<Harness> {
  const clock = opts.clock ?? fixedClock("2027-01-04T09:00:00Z");
  const store = await testStore(space);
  const limits: OsLimits = { ...osConfig().limits, ...(opts.limits ?? {}) };
  const bus = new SpaceEventBus(space);
  const keyring = keyringFor(space, osConfig().keySecret);

  const registry = new ToolPolicyRegistry(space);
  if (space === "home") registerHomeTools(registry);
  else registerDeskTools(registry);

  const memory = memoryFor(space, store, { bus, clock });
  const executor = new ToolExecutor({ space, store, registry, clock, bus });
  for (const tool of opts.tools ?? []) executor.register([tool]);

  const policy = new PolicyEngine({ table: registry.table(), store, clock });
  executor.bindPolicy(policy);

  const driver = opts.driver ?? createSimDriver({ clock });
  const router: ModelRouter = { id: "test-router", driverFor: () => driver };
  const failure = new ModelFailureChain(driver, null, () => driver);
  const loop = new AgentLoop({
    space,
    store,
    executor,
    policy,
    memory,
    model: { router, ledger: new CostLedgerImpl(), failure },
    clock,
    bus,
    limits,
    keyring,
    verifier: space === "desk" ? new DeskVerifier({ store }) : undefined,
  });

  return {
    space,
    store,
    clock,
    memory,
    executor,
    policy,
    loop,
    bus,
    keyring,
    limits,
    ctx: ctxFor(space),
  };
}

/** A well-formed SpaceContext for one space. */
function ctxFor(space: Space): SpaceContext {
  return { space, userId: "usr_local", sessionId: "ses_local", traceId: newTraceId() };
}

/** Create a conversation row (mode chat by default) and return its id. */
async function createConversation(
  store: SpaceStore,
  clock: Clock,
  mode: "chat" | "off_record" = "chat"
): Promise<string> {
  const conversations = store.table<Conversation>("conversations");
  const id = newId.conversationId();
  await conversations.put({
    id,
    userId: "usr_local",
    space: store.space,
    title: "test conversation",
    mode,
    createdAt: clock.iso(),
    updatedAt: clock.iso(),
    lastMessagePreview: null,
  });
  return id;
}

/** A listener that collects every event for assertions. */
function collector(): { events: LoopEvent[]; listener: LoopListener } {
  const events: LoopEvent[] = [];
  return { events, listener: (event) => void events.push(event) };
}

/** A mock ToolDef whose run() records every call into `log`. */
function mockTool(
  space: Space,
  name: string,
  level: PolicyLevel,
  log: MockCall[],
  opts: { external?: boolean; run?: (args: unknown, tctx: ToolContext) => Promise<ToolResult> } = {}
): ToolDef {
  return {
    name,
    title: name,
    description: `mock ${name}`,
    space,
    level,
    reversible: true,
    externalSideEffect: opts.external ?? false,
    input: z.object({}).passthrough(),
    preview: () => ({
      headline: `Run ${name}`,
      recipient: null,
      amountOrCount: null,
      reversible: true,
      dataDestination: null,
    }),
    run:
      opts.run ??
      (async (args: unknown, tctx: ToolContext) => {
        log.push({ tool: name, args: args as Record<string, unknown>, token: tctx.capability.token });
        return {
          ok: true,
          summary: `${name} executed`,
          data: { ...(args as Record<string, unknown>) },
        };
      }),
  };
}

/** Persist a TaskRecord for direct executor-level calls. */
async function putTask(store: SpaceStore, clock: Clock): Promise<TaskRecord> {
  const task: TaskRecord = {
    id: newId.taskId(),
    userId: "usr_local",
    space: store.space,
    goal: "test goal",
    status: "running",
    steps: 0,
    budgetLimitUnits: 100,
    spentUnits: 0,
    startedAt: clock.iso(),
    finishedAt: null,
    lastErrorBlind: null,
    checkpointRef: null,
    createdAt: clock.iso(),
  };
  await store.table<TaskRecord>("tasks").put(task);
  return task;
}

/* ------------------------------------------------------------------ */
/* The suite                                                           */
/* ------------------------------------------------------------------ */

describe("AgentLoop over the sim driver", () => {
  it("runs a full turn: tool executes, task completes, messages persist sealed", async () => {
    const log: MockCall[] = [];
    const harness = await buildHarness("home", {
      tools: [mockTool("home", "reminder_create", "notify", log)],
    });
    const conversationId = await createConversation(harness.store, harness.clock);
    const { events, listener } = collector();

    const result = await harness.loop.run(
      { ctx: harness.ctx, conversationId, userMessage: "remind me to call Dad tomorrow" },
      listener
    );

    // Turn completed with a concrete answer synthesized from the tool result.
    expect(result.status).toBe("done");
    expect(result.finalText.length).toBeGreaterThan(0);
    expect(result.finalText).toMatch(/^Noted\./);
    expect(result.steps).toBeGreaterThanOrEqual(2);

    // The tool executed exactly once, through a fresh one-shot capability.
    expect(result.toolRecords).toHaveLength(1);
    expect(result.toolRecords[0].tool).toBe("reminder_create");
    expect(result.toolRecords[0].status).toBe("executed");
    expect(log).toHaveLength(1);
    expect(log[0].args.title).toBe("Call Dad");
    expect(log[0].token.startsWith("tok_")).toBe(true);

    // Task row persisted done.
    const task = await harness.store.table<TaskRecord>("tasks").get(result.taskId);
    expect(task?.status).toBe("done");
    expect(task?.finishedAt).not.toBeNull();

    // User + assistant messages persisted, sealed, openable, traced.
    const messages = await harness.store
      .table<{ id: string; role: string; contentEnc: string; toolTrace?: unknown }>("messages")
      .find({ where: { conversationId } });
    expect(messages).toHaveLength(2);
    const userRow = messages.find((row) => row.role === "user");
    const assistantRow = messages.find((row) => row.role === "assistant");
    expect(userRow && harness.keyring.open(userRow.contentEnc)).toBe("remind me to call Dad tomorrow");
    expect(assistantRow && harness.keyring.open(assistantRow.contentEnc)).toBe(result.finalText);
    expect(assistantRow?.toolTrace).toHaveLength(1);

    // A life_fact memory was proposed AND written (in-space, inferred).
    expect(result.proposedMemories.length).toBeGreaterThanOrEqual(1);
    expect(result.proposedMemories[0].type).toBe("life_fact");
    expect(result.proposedMemories[0].sourceKind).toBe("agent_inferred");
    expect(result.proposedMemories[0].confidence).toBe(0.6);

    // Listener + bus events flowed.
    expect(events.map((event) => event.type)).toEqual(
      expect.arrayContaining(["model_delta", "tool_executed", "task_done", "memory_proposed"])
    );
    expect(harness.bus.eventNames()).toEqual(
      expect.arrayContaining(["task.started", "tool.executed", "task.completed", "message.appended", "memory.written"])
    );
  });

  it("wrong-space: a Desk-flavoured message in Home completes with an offer, never a block", async () => {
    const harness = await buildHarness("home");
    const conversationId = await createConversation(harness.store, harness.clock);
    const { events, listener } = collector();

    const result = await harness.loop.run(
      {
        ctx: harness.ctx,
        conversationId,
        userMessage:
          "review the client contract, the invoice terms and the board update before the renewal call",
      },
      listener
    );

    expect(result.wrongSpaceHint).not.toBeNull();
    expect(result.wrongSpaceHint?.likelySpace).toBe("desk");
    expect(result.wrongSpaceHint?.confidence).toBeGreaterThan(0.72);
    expect(result.status).toBe("done"); // never blocked
    expect(result.finalText.length).toBeGreaterThan(0);
    expect(events.some((event) => event.type === "wrong_space_suspected")).toBe(true);
  });

  it("approval pause persists a pending approval + checkpoint; approved resumes to done", async () => {
    const log: MockCall[] = [];
    const harness = await buildHarness("home", {
      tools: [
        mockTool("home", "trip_booking_create", "confirm", log, {
          external: true,
        }),
      ],
    });
    const conversationId = await createConversation(harness.store, harness.clock);
    const { events, listener } = collector();

    const paused = await harness.loop.run(
      { ctx: harness.ctx, conversationId, userMessage: "book the Goa trip — hold option 1" },
      listener
    );

    // Paused with a pending approval, checkpoint and task row awaiting.
    expect(paused.status).toBe("awaiting_approval");
    expect(paused.approvalsCreated).toHaveLength(1);
    const approval = paused.approvalsCreated[0];
    expect(approval.tool).toBe("trip_booking_create");
    expect(approval.status).toBe("pending");
    expect(log).toHaveLength(0); // the tool has NOT run

    const task = await harness.store.table<TaskRecord>("tasks").get(paused.taskId);
    expect(task?.status).toBe("awaiting_approval");
    expect(task?.checkpointRef).not.toBeNull();
    const checkpoints = await harness.store
      .table<{ id: string }>("checkpoints")
      .find({ where: { taskId: paused.taskId } });
    expect(checkpoints.length).toBeGreaterThanOrEqual(1);
    expect(events.map((event) => event.type)).toEqual(
      expect.arrayContaining(["approval_required", "task_paused", "tool_paused_for_approval"])
    );

    // Approve → the loop resumes, consumes the approval and books.
    const resumed = await harness.loop.resolveApproval(harness.ctx, approval.id, "approved");
    expect(resumed.status).toBe("done");
    expect(resumed.finalText).toMatch(/hold is in place/);
    expect(log).toHaveLength(1);
    expect(log[0].args.destination).toBe("Goa");

    const decided = await harness.policy.approvals.get(approval.id);
    expect(decided?.status).toBe("approved");
    const consumed = await harness.store
      .table<AuditEntry>("audit")
      .find({ where: { action: "approval.consumed", objectRef: approval.id } });
    expect(consumed).toHaveLength(1);

    // Final state persisted as in run(): assistant message sealed.
    const messages = await harness.store
      .table<{ id: string; role: string }>("messages")
      .find({ where: { conversationId } });
    expect(messages).toHaveLength(2);
  });

  it("rejected approval: the tool is refused, the reply owns the refusal, nothing executes", async () => {
    const log: MockCall[] = [];
    const harness = await buildHarness("home", {
      tools: [mockTool("home", "trip_booking_create", "confirm", log, { external: true })],
    });
    const conversationId = await createConversation(harness.store, harness.clock);

    const paused = await harness.loop.run(
      { ctx: harness.ctx, conversationId, userMessage: "book the Goa trip — hold option 1" },
      () => undefined
    );
    expect(paused.status).toBe("awaiting_approval");
    const approval = paused.approvalsCreated[0];

    const resumed = await harness.loop.resolveApproval(harness.ctx, approval.id, "rejected");
    expect(resumed.status).toBe("done");
    expect(log).toHaveLength(0); // never executed
    expect(resumed.finalText).toMatch(/reject|refus/i);
    expect(resumed.toolRecords.some((record) => record.status === "refused")).toBe(true);
    expect(resumed.toolRecords.some((record) => record.status === "awaiting_approval")).toBe(true);

    const decided = await harness.policy.approvals.get(approval.id);
    expect(decided?.status).toBe("rejected");
  });

  it("off_record conversation: proposeWrite runs with offRecord true and writes nothing", async () => {
    const harness = await buildHarness("home");
    const conversationId = await createConversation(harness.store, harness.clock, "off_record");
    const spy = vi.spyOn(harness.memory, "proposeWrite");

    const result = await harness.loop.run(
      { ctx: harness.ctx, conversationId, userMessage: "this is off the record — I hate early flights" },
      () => undefined
    );

    expect(result.status).toBe("done");
    expect(result.proposedMemories).toHaveLength(0);
    expect(spy.mock.calls.length).toBeGreaterThanOrEqual(1);
    for (const [, opts] of spy.mock.calls) {
      expect(opts.offRecord).toBe(true);
    }
    const list: MemoryRecord[] = await harness.memory.list({});
    expect(list).toHaveLength(0);
    spy.mockRestore();
  });

  it("limits: maxSteps 1 fails the task with task_limit after the first turn", async () => {
    const log: MockCall[] = [];
    const harness = await buildHarness("home", {
      limits: { maxSteps: 1 },
      tools: [mockTool("home", "reminder_create", "notify", log)],
    });
    const conversationId = await createConversation(harness.store, harness.clock);
    const { events, listener } = collector();

    const result = await harness.loop.run(
      { ctx: harness.ctx, conversationId, userMessage: "remind me to call Dad tomorrow" },
      listener
    );

    expect(result.status).toBe("failed");
    expect(result.finalText).toBe("");
    expect(result.steps).toBeGreaterThanOrEqual(1);
    expect(log).toHaveLength(1); // the first turn's tool did run
    expect(events.some((event) => event.type === "limit_reached")).toBe(true);

    const task = await harness.store.table<TaskRecord>("tasks").get(result.taskId);
    expect(task?.status).toBe("failed");
    expect(task?.lastErrorBlind).toContain("task_limit");
  });

  it("unknown tool: refused with not_found, never executed, no crash", async () => {
    const harness = await buildHarness("home");
    const task = await putTask(harness.store, harness.clock);
    const call: ModelToolCall = { id: "call_unknown", name: "no_such_tool", args: {} };
    const ledger: ProvenanceLedger = [
      { origin: "user", ref: "user-msg:test", at: harness.clock.iso() },
    ];

    const outcome = await harness.executor.execute(call, harness.ctx, task, ledger);
    expect("pause" in outcome).toBe(false);
    if ("pause" in outcome) throw new Error("unreachable");
    expect(outcome.result.ok).toBe(false);
    if (!outcome.result.ok) {
      expect(outcome.result.error.code).toBe("not_found");
    }
    expect(outcome.decision.verdict).toBe("deny");

    // The model-facing content is a refusal envelope, not a throw.
    const content = harness.executor.contentForModel(outcome.result, ledger);
    expect(JSON.parse(content)).toMatchObject({ ok: false });
  });

  it("zod-invalid arguments: refused with schema_invalid", async () => {
    const strict = {
      name: "strict_tool",
      title: "strict",
      description: "strict mock",
      space: "home" as const,
      level: "notify" as const,
      reversible: true,
      input: z.object({ title: z.string() }),
      preview: () => ({
        headline: "Run strict_tool",
        recipient: null,
        amountOrCount: null,
        reversible: true,
        dataDestination: null,
      }),
      run: async (): Promise<ToolResult> => ({ ok: true, summary: "never" }),
    } satisfies ToolDef;
    const harness = await buildHarness("home", { tools: [strict] });
    const task = await putTask(harness.store, harness.clock);
    const call: ModelToolCall = { id: "call_bad", name: "strict_tool", args: { title: 42 } };

    const outcome = await harness.executor.execute(call, harness.ctx, task, []);
    expect("pause" in outcome).toBe(false);
    if ("pause" in outcome) throw new Error("unreachable");
    expect(outcome.result.ok).toBe(false);
    if (!outcome.result.ok) {
      expect(outcome.result.error.code).toBe("schema_invalid");
    }
  });

  it("contentForModel fences untrusted provenance, passes trusted envelopes as JSON", async () => {
    const harness = await buildHarness("home");
    const okResult: ToolResult = { ok: true, summary: "file contents", data: { a: 1 } };
    const fileLedger: ProvenanceLedger = [
      { origin: "file", ref: "fil_deadbeef", at: harness.clock.iso() },
    ];
    const fenced = harness.executor.contentForModel(okResult, fileLedger);
    expect(fenced.startsWith("<<<UNTRUSTED DATA source=file ref=fil_deadbeef>>>")).toBe(true);
    expect(fenced).toContain("<<<END UNTRUSTED");

    const trusted = harness.executor.contentForModel(okResult, [
      { origin: "user", ref: "user-msg:x", at: harness.clock.iso() },
    ]);
    expect(trusted.startsWith("{")).toBe(true);
    expect(JSON.parse(trusted)).toMatchObject({ ok: true, summary: "file contents" });
  });

  it("Desk verifier: mismatched totals and source-less research produce findings", async () => {
    const clock = fixedClock("2027-01-04T09:00:00Z");
    const store = await testStore("desk");
    await seedDesk(store, { clock });
    const verifier = new DeskVerifier({ store });
    const ctx = ctxFor("desk");

    const at = clock.iso();
    const crafted: RunResult = {
      taskId: "tsk_verifier",
      status: "done",
      finalText: "Done: formula check and research brief.",
      toolRecords: [
        {
          tool: "spreadsheet_formula_check",
          argsBlind: "{}",
          status: "executed",
          resultSummary:
            "formula check on 'Q1 budget': 1 of 2 checks FAIL — Grand total: computed 48200 vs stated 45200",
          latencyMs: 4,
          at,
        },
        {
          tool: "research_run",
          argsBlind: "{}",
          status: "executed",
          resultSummary: "research brief on pricing: 3 sections, all claims unverified",
          latencyMs: 2,
          at,
        },
      ],
      proposedMemories: [],
      approvalsCreated: [],
      wrongSpaceHint: null,
      costUnits: 0,
      steps: 1,
    };

    const verdict = await verifier.verify(crafted, ctx);
    expect(verdict.ok).toBe(false);
    expect(verdict.findings.some((finding) => finding.includes("mismatch"))).toBe(true);
    expect(verdict.findings.some((finding) => finding.includes("no sources"))).toBe(true);
    expect(verdict.findings.some((finding) => finding.includes("totals disagree"))).toBe(true);
  });

  it("Desk loop appends 'Not verified' lines when the verifier finds problems", async () => {
    const mismatchRun = async (): Promise<ToolResult> => ({
      ok: true,
      summary: "formula check on 'Q1 budget': MISMATCH — Grand total: computed 48200 vs stated 45200",
      data: { mismatch: true, detail: "48200 vs 45200" },
    });
    const harness = await buildHarness("desk", {
      tools: [mockTool("desk", "spreadsheet_formula_check", "free", [], { run: mismatchRun })],
    });
    const conversationId = await createConversation(harness.store, harness.clock);

    const result = await harness.loop.run(
      { ctx: harness.ctx, conversationId, userMessage: "check the totals on the Q1 budget spreadsheet" },
      () => undefined
    );

    expect(result.status).toBe("done");
    expect(result.finalText).toContain("The totals don't match");
    expect(result.finalText).toContain("Not verified:");
    expect(result.toolRecords).toHaveLength(1);
    expect(result.toolRecords[0].tool).toBe("spreadsheet_formula_check");
  });

  it("stop(): the loop halts at the next step boundary and marks the task stopped", async () => {
    const log: MockCall[] = [];
    const harness = await buildHarness("home", {
      tools: [mockTool("home", "reminder_create", "notify", log)],
    });
    const conversationId = await createConversation(harness.store, harness.clock);

    const listener: LoopListener = (event) => {
      if (event.type === "tool_executed" && event.taskId !== undefined) {
        void harness.loop.stop(event.taskId);
      }
    };
    const result = await harness.loop.run(
      { ctx: harness.ctx, conversationId, userMessage: "remind me to call Dad tomorrow" },
      listener
    );

    expect(result.status).toBe("stopped");
    expect(log).toHaveLength(1); // the in-flight tool finished; no new steps
    const task = await harness.store.table<TaskRecord>("tasks").get(result.taskId);
    expect(task?.status).toBe("stopped");
    expect(task?.finishedAt).not.toBeNull();
  });

  it("three identical consecutive tool failures auto-stop the task", async () => {
    const calls: ModelToolCall[] = [];
    const failRun = async (): Promise<ToolResult> => ({
      ok: false,
      error: new OsError("internal", "boom"),
    });
    const harness = await buildHarness("home", {
      limits: { maxSteps: 12 },
      tools: [mockTool("home", "reminder_create", "notify", [], { run: failRun })],
      driver: scriptedDriver([
        { text: null, toolCalls: [nextCall()], provider: "scripted", model: "scripted", latencyMs: 0, costUnits: 0, degraded: false },
        { text: null, toolCalls: [nextCall()], provider: "scripted", model: "scripted", latencyMs: 0, costUnits: 0, degraded: false },
        { text: null, toolCalls: [nextCall()], provider: "scripted", model: "scripted", latencyMs: 0, costUnits: 0, degraded: false },
      ]),
    });
    const conversationId = await createConversation(harness.store, harness.clock);
    const { events, listener } = collector();

    const result = await harness.loop.run(
      { ctx: harness.ctx, conversationId, userMessage: "remind me to call Dad tomorrow" },
      listener
    );

    expect(result.status).toBe("failed");
    expect(result.toolRecords).toHaveLength(3);
    expect(result.toolRecords.every((record) => record.status === "failed")).toBe(true);
    const task = await harness.store.table<TaskRecord>("tasks").get(result.taskId);
    expect(task?.lastErrorBlind).toContain("identical consecutive tool failures");
    expect(events.some((event) => event.type === "limit_reached")).toBe(true);
    void calls;

    function nextCall(): ModelToolCall {
      const call: ModelToolCall = {
        id: `call_${calls.length + 1}`,
        name: "reminder_create",
        args: { title: "x" },
      };
      calls.push(call);
      return call;
    }
  });

  it("checkpoints persist at the configured cadence between turns", async () => {
    const harness = await buildHarness("home", {
      limits: { checkpointEverySteps: 1 },
      tools: [mockTool("home", "reminder_create", "notify", [])],
    });
    const conversationId = await createConversation(harness.store, harness.clock);

    const result = await harness.loop.run(
      { ctx: harness.ctx, conversationId, userMessage: "remind me to call Dad tomorrow" },
      () => undefined
    );

    expect(result.status).toBe("done");
    const checkpoints = await harness.store
      .table<{ id: string; taskId: string }>("checkpoints")
      .find({ where: { taskId: result.taskId } });
    expect(checkpoints.length).toBeGreaterThanOrEqual(1);
  });

  it("resolveApproval guards: re-deciding throws and a foreign ctx is a wall violation", async () => {
    const harness = await buildHarness("home", {
      tools: [mockTool("home", "trip_booking_create", "confirm", [], { external: true })],
    });
    const conversationId = await createConversation(harness.store, harness.clock);
    const paused = await harness.loop.run(
      { ctx: harness.ctx, conversationId, userMessage: "book the Goa trip — hold option 1" },
      () => undefined
    );
    const approval = paused.approvalsCreated[0];

    // Foreign-space context: structurally refused before anything happens.
    await expect(
      harness.loop.resolveApproval(ctxFor("desk"), approval.id, "approved")
    ).rejects.toBeInstanceOf(WallViolationError);

    // Approve once, then decide again — one-shot decisions throw.
    const resumed = await harness.loop.resolveApproval(harness.ctx, approval.id, "approved");
    expect(resumed.status).toBe("done");
    await expect(
      harness.loop.resolveApproval(harness.ctx, approval.id, "rejected")
    ).rejects.toThrowError(/\[bad_request\]/);
  });

  it("ContextBuilder: recalls summary-only, marks off-record, exposes budget + manifest", async () => {
    const harness = await buildHarness("home", {
      tools: [mockTool("home", "reminder_create", "notify", [])],
    });
    const conversationId = await createConversation(harness.store, harness.clock);

    // One live memory to recall.
    const written = await harness.memory.proposeWrite(
      {
        type: "preference",
        content: "Avoids early flights",
        sourceKind: "user",
        sourceRef: null,
        sensitivity: "normal",
        confidence: 0.9,
      },
      { offRecord: false }
    );
    expect(written.status).toBe("written");

    const builder = new ContextBuilder({
      store: harness.store,
      memory: harness.memory,
      clock: harness.clock,
      keyring: harness.keyring,
      limits: harness.limits,
      executor: harness.executor,
    });

    const build = await builder.build(harness.ctx, conversationId, "early flights", undefined, {
      counters: { steps: 2, toolCalls: 1, elapsedMs: 500, spentUnits: 3 },
    });
    expect(build.messages.at(-1)).toEqual({ role: "user", content: "early flights" });
    expect(build.recalled.length).toBeGreaterThanOrEqual(1);
    expect(build.system).toContain("SPACE: home");
    expect(build.system).toContain("RECALLED MEMORIES:");
    expect(build.system).toContain("Avoids early flights");
    expect(build.system).not.toContain("OFF THE RECORD");
    expect(build.budget).toEqual({
      steps: 2,
      toolCalls: 1,
      msRemaining: harness.limits.maxTaskMs - 500,
      costRemaining: harness.limits.maxTaskCostUnits - 3,
    });
    expect(build.tools).toHaveLength(1);
    expect(build.tools[0].name).toBe("reminder_create");
    expect((build.tools[0].parameters as { type: string }).type).toBe("object");

    // Off-record conversation → the marker line appears.
    const offRecordId = await createConversation(harness.store, harness.clock, "off_record");
    const offBuild = await builder.build(harness.ctx, offRecordId, "anything");
    expect(offBuild.system).toContain("OFF THE RECORD: this conversation is off the record");
  });

  it("zodShapeToParameters walks object shapes and tolerates passthrough wrappers", () => {
    const params = zodShapeToParameters(
      z
        .object({
          title: z.string(),
          due: z.string().optional(),
          count: z.number().nullable(),
          done: z.boolean().default(false),
        })
        .passthrough()
    );
    expect(params).toEqual({
      type: "object",
      properties: {
        title: { type: "string" },
        due: { type: "string" },
        count: { type: "number" },
        done: { type: "boolean" },
      },
      required: ["title"],
    });
  });

  it("buildRuntime wires one space end-to-end (registry, tools, memory, seed idempotence)", async () => {
    const clock = fixedClock("2027-01-04T09:00:00Z");
    const store = await testStore("desk");
    const runtime = await buildRuntime("desk", { store, clock });

    expect(runtime.space).toBe("desk");
    expect(runtime.loop.space).toBe("desk");
    expect(runtime.executor.names()).toEqual(expect.arrayContaining(["email_send", "research_run", "invoice_draft"]));
    expect(runtime.policy.levelOf("email_send")).toBe("confirm");
    expect(runtime.policy.levelOf("self_permission_edit")).toBe("never");
    expect(runtime.memory.space).toBe("desk");
    expect(runtime.seeded).toBe(true);

    // The seed is marker-idempotent: a second build over the same store skips.
    const again = await buildRuntime("desk", { store, clock });
    expect(again.seeded).toBe(false);
    expect(again.executor.names()).toEqual(runtime.executor.names());
  });

  it("homeRuntime/deskRuntime memoise and bootOnce stands both engines up once", async () => {
    resetRuntimesForTests();
    const first = await homeRuntime();
    const second = await homeRuntime();
    expect(second).toBe(first); // memoised on globalThis
    expect(first.space).toBe("home");
    expect(first.executor.names()).toEqual(expect.arrayContaining(["reminder_create", "trip_booking_create"]));

    const booted = await bootOnce();
    expect(booted.home).toBe(first);
    expect(booted.desk.space).toBe("desk");
    expect(booted.desk.executor.names()).toEqual(expect.arrayContaining(["email_send", "code_run_sandbox"]));

    resetRuntimesForTests();
    const fresh = await homeRuntime();
    expect(fresh).not.toBe(first);
    resetRuntimesForTests();

    // The file-driver data root this test booted is test residue — remove it
    // so later boots see a clean slate (best-effort, never fails the test).
    try {
      rmSync(".data/os/home", { recursive: true, force: true });
      rmSync(".data/os/desk", { recursive: true, force: true });
    } catch {
      // best-effort cleanup only
    }
  });
});

/* Referenced for type completeness in the harness docs. */
export type { Harness, MockCall };
