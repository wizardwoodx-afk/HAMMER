// Single-step execution — the executor's unit of work (Spec §3.1, §6.5, §4.2).
/**
 * {@link executeOneStep} runs ONE attempt of ONE plan step end to end:
 *
 * 1. mark the step running in todo.md;
 * 2. resolve `$ref` placeholders against completed dependency results
 *    (Spec §6.5 — never guess) and emit `step.binding_resolved`;
 * 3. dispatch: registry tool, gateway-backed `llm.reason`, or unknown-action
 *    failure;
 * 4. permission gate (F4): denied steps end `skipped` with a
 *    `permission denied: …` error (retrying a denial cannot heal it);
 *    allowed steps carry the authorization into the tool context;
 * 5. snapshot the workspace before any world-mutating tool (Spec §4.2 C2);
 * 6. invoke the tool under a timeout + the run's abort signal;
 * 7. persist the observation (full output → run store, digest → event);
 * 8. evaluate acceptance checks (inner verifier horizon) when the tool
 *    succeeded — a failed tool call fails the step outright, checks are for
 *    proving success, not diagnosing failure;
 * 9. emit `step.outcome`, update the todo mark, journal touched paths, and
 *    record the result envelope for future `$ref` binding.
 *
 * The function returns a {@link StepOutcome} VALUE for every operational
 * failure (CONVENTIONS §4) and throws only {@link AbortError} — the runner
 * propagates aborts after flushing its pending emits.
 */

import { checkAbort, withTimeout } from "../shared/async";
import { AbortError, ToolExecutionError, toEngineError } from "../shared/errors";
import { contentFingerprint, stableStringify } from "../shared/json";
import { oneLineDigest } from "../shared/text";
import type { PlanStep, RiskLevel } from "../shared/plan";
import type { ToolAuthorization, ToolContext, ToolDefinition, ToolResult } from "../shared/tool";
import type { PermissionChoice } from "../shared/tool";
import { resolveArgs, reportFromError, type BindingReportEntry } from "./bind";
import { CheckpointManager, type CheckpointIo } from "./checkpoints";
import { evaluateChecks } from "./checks/evaluator";
import { buildObservation, type Observation } from "./observation";
import { shouldRetry } from "./retry";
import { TodoManager, type TodoIo } from "./todo";
import { collectTouchedPaths } from "./journal";
import type { ExecutorDeps, StepOutcome, StepResultValue } from "./types";

// ---------------------------------------------------------------------------
// Run context (per-run mutable state the step shares with the scheduler)
// ---------------------------------------------------------------------------

/** State shared by all step attempts within one `runPlan` invocation. */
export interface StepRunContext {
  /** Completed step results, keyed by step id — the $ref binding source. */
  results: Map<string, StepResultValue>;
  /** The run's todo.md manager (mark syncs + user-edit baseline). */
  todo: TodoManager;
  /** The run's checkpoint manager (pre-mutation snapshots). */
  checkpoints: CheckpointManager;
  /** Cooperative cancellation for long tools (the run's signal). */
  signal?: AbortSignal;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Execute one attempt of one plan step.
 *
 * @param step - the plan step (statuses on the step object are NOT mutated —
 *   the runner owns plan state; this function reports via the outcome).
 * @param attempt - 1-based attempt number for this step.
 * @param deps - resolved executor dependencies.
 * @param ctx - per-run shared state (results map, todo, checkpoints, signal).
 * @returns the attempt's outcome; `status` is one of done/failed/skipped.
 * @throws {AbortError} when the run's signal fired mid-attempt — after the
 *   tool-failure event has been emitted so the trace shows the cutoff.
 */
export async function executeOneStep(
  step: PlanStep,
  attempt: number,
  deps: ExecutorDeps,
  ctx: StepRunContext,
): Promise<StepOutcome> {
  checkAbort(ctx.signal, `step ${step.id} entry`);

  const todoIo: TodoIo = { fs: deps.fs, events: deps.events, clock: deps.clock };
  await ctx.todo.syncStepStatus(step.id, "running", todoIo);

  // -- 1. Bind $refs (Spec §6.5) -------------------------------------------
  let boundArgs: Record<string, unknown>;
  let argsDigest: string;
  try {
    const resolved = resolveArgs(step.args, ctx.results);
    boundArgs = resolved.value;
    argsDigest = fnvArgsDigest(boundArgs);
    await emitBindingResolved(deps, step.id, resolved.report);
  } catch (error) {
    // Never guess: an unbindable ref fails the attempt with the full report.
    const report = reportFromError(error);
    await emitBindingResolved(deps, step.id, report);
    const message = error instanceof Error ? error.message : String(error);
    return await finishFailed(deps, ctx, step, attempt, message, undefined, undefined);
  }

  // -- 2. Resolve the dispatch target --------------------------------------
  const dispatch = resolveDispatch(step, deps);

  if (dispatch.kind === "unknown") {
    const message = `unknown action "${step.action}" — not in the tool registry and not the built-in llm.reason marker`;
    await deps.events["tool.failed"]({
      tool: step.action,
      stepId: step.id,
      code: "tool.unknown",
      message,
      attempt,
      willRetry: false,
    });
    return await finishFailed(deps, ctx, step, attempt, message, undefined, undefined);
  }

  const toolName = dispatch.kind === "tool" ? dispatch.tool.name : "llm.reason";

  // -- 3. The step left the scheduler with bound args ----------------------
  await deps.events["step.dispatched"]({
    stepId: step.id,
    attempt,
    tool: toolName,
    boundArgsDigest: argsDigest,
  });

  // -- 4. Permission gate (tools only; llm.reason touches no world) --------
  let authorization: ToolAuthorization;
  let tool: ToolDefinition<unknown, unknown> | null = null;

  if (dispatch.kind === "tool") {
    tool = dispatch.tool;
    const awaitingRisk = effectiveRisk(step.riskLevel, tool.riskLevel);
    if (!tool.readOnly && awaitingRisk === "high") {
      // Spec §4.2: high-risk steps surface the JIT permission point. The
      // gate owns the live prompt; this event marks the wait for the UI
      // (zero-duration when a policy rule auto-allows).
      await deps.events["step.awaiting_approval"]({
        stepId: step.id,
        riskLevel: awaitingRisk,
      });
    }

    let decision: Awaited<ReturnType<ExecutorDeps["gate"]["decide"]>>;
    try {
      decision = await deps.gate.decide({
        tool,
        args: boundArgs,
        runId: deps.runId,
        workspaceRoot: deps.workspaceRoot,
        principal: deps.principal,
        signal: ctx.signal,
      });
    } catch (error) {
      // Gate infrastructure failure: an operational step failure (retryable),
      // never a silent allow (deny-by-default, CONVENTIONS §1.5).
      const message = `gate error: ${error instanceof Error ? error.message : String(error)}`;
      return await finishFailed(deps, ctx, step, attempt, message, undefined, undefined);
    }

    if (!decision.allow) {
      const reason = `permission denied: ${decision.reason}`;
      await journalApprovalAudit(deps, step, attempt, tool.name, argsDigest, "deny", tool.riskLevel);
      await deps.events["tool.denied"]({
        tool: tool.name,
        stepId: step.id,
        reason: decision.reason,
      });
      // Skipped, not failed: the step never ran, and a denial is not an
      // execution defect — the runner does not burn retries on it.
      return await finishSkipped(deps, ctx, step, attempt, reason);
    }

    authorization = {
      mode: decision.mode,
      ruleId: decision.ruleId,
      decidedAt: deps.clock(),
    };
    if (decision.mode === "granted") {
      await journalApprovalAudit(deps, step, attempt, tool.name, argsDigest, "allow_once", tool.riskLevel);
    }

    // -- 5. Snapshot before any world-mutating tool (Spec §4.2) ------------
    if (!tool.readOnly) {
      const io: CheckpointIo = checkpointIoFor(deps);
      let snapshot: Awaited<ReturnType<CheckpointManager["snapshotBefore"]>>;
      try {
        snapshot = await ctx.checkpoints.snapshotBefore(step, io);
      } catch (error) {
        // Cannot snapshot → do not mutate (Spec §4.2 safety contract): the
        // step fails BEFORE the tool runs, with the checkpoint error visible.
        const message = `checkpoint failed (mutation refused): ${error instanceof Error ? error.message : String(error)}`;
        return await finishFailed(deps, ctx, step, attempt, message, undefined, undefined);
      }
      if (!snapshot.empty) {
        deps.log.debug("checkpoint captured", {
          stepId: step.id,
          checkpointId: snapshot.checkpointId,
          files: snapshot.files.length,
          skipped: snapshot.skipped.length,
        });
      }
    }
  } else {
    // llm.reason spends budget (guarded by the gateway) but touches no
    // world capability — the permission gate governs world actions (F4).
    // Documented contract: a runtime wanting to gate model calls registers
    // its own `llm.reason` tool, which takes precedence (resolveDispatch).
    authorization = { mode: "readonly", decidedAt: deps.clock() };
  }

  // -- 6. Invoke ------------------------------------------------------------
  checkAbort(ctx.signal, `step ${step.id} pre-invoke`);
  await deps.events["step.tool_invoked"]({
    stepId: step.id,
    tool: toolName,
    argsDigest,
    attempt,
  });
  await deps.events["tool.invoked"]({
    tool: toolName,
    stepId: step.id,
    attempt,
    readOnly: tool?.readOnly ?? false,
  });

  let toolResult: ToolResult<unknown>;
  let durationMs: number;
  try {
    if (dispatch.kind === "tool" && tool) {
      const timed = await timedInvocation(
        invokeTool(step, attempt, tool, boundArgs, authorization, deps, ctx),
        deps.config.shellTimeoutMs,
        step,
        attempt,
        deps,
      );
      toolResult = timed.result;
      durationMs = timed.durationMs;
    } else {
      const timed = await timedInvocation(
        invokeReason(step, attempt, boundArgs, deps, ctx),
        deps.config.llmTimeoutMs,
        step,
        attempt,
        deps,
      );
      toolResult = timed.result;
      durationMs = timed.durationMs;
    }
  } catch (error) {
    const engineError = toEngineError(error);
    if (engineError instanceof AbortError) {
      // Abort: emit the cutoff for the trace, then let the runner propagate.
      await deps.events["tool.failed"]({
        tool: toolName,
        stepId: step.id,
        code: engineError.code,
        message: engineError.message,
        attempt,
        willRetry: false,
      });
      throw engineError;
    }
    const wrapped = new ToolExecutionError(
      `tool.${toolName}.threw`,
      engineError.message,
      { stepId: step.id, attempt, cause: engineError.name },
      engineError,
    );
    await deps.events["tool.failed"]({
      tool: toolName,
      stepId: step.id,
      code: wrapped.code,
      message: wrapped.message,
      attempt,
      willRetry: willRetry(deps, step, attempt, wrapped.message),
    });
    return await finishFailed(deps, ctx, step, attempt, wrapped.message, undefined, undefined);
  }

  // -- 7. Observation -------------------------------------------------------
  const observation = await buildObservation({
    runId: deps.runId,
    stepId: step.id,
    tool: toolName,
    attempt,
    toolResult,
    durationMs,
    artifacts: deps.artifacts,
  });
  await deps.events["step.observation"](observation.payload);

  if (toolResult.ok) {
    await deps.events["tool.succeeded"]({
      tool: toolName,
      stepId: step.id,
      durationMs,
      digest: observation.digest,
      resultRef: observation.resultRef,
    });
  } else {
    const error = toolResult.error;
    await deps.events["tool.failed"]({
      tool: toolName,
      stepId: step.id,
      code: error?.code ?? "tool.failed",
      message: error?.message ?? "tool reported failure without error payload",
      attempt,
      willRetry: willRetry(deps, step, attempt, error?.message ?? ""),
    });
  }

  // Touched-path journaling happens for both outcomes — a failed write may
  // still have created the file (Spec §4.2: snapshot candidates next time).
  deps.journal.recordMany(collectTouchedPaths(step.action, boundArgs, toolResult));

  // -- 8. Verdict -----------------------------------------------------------
  if (!toolResult.ok) {
    // Checks prove success; an ok:false result fails the step outright.
    const message = toolResult.error
      ? `${toolResult.error.code}: ${toolResult.error.message}`
      : "tool reported failure without error payload";
    return await finishFailed(deps, ctx, step, attempt, message, observation, durationMs);
  }

  const verdict = await evaluateChecks(step, observation, deps);
  await deps.events["step.checks_evaluated"]({
    stepId: step.id,
    results: verdict.results,
    allPassed: verdict.allPassed,
  });

  if (!verdict.allPassed) {
    const failedCheckIds = verdict.results
      .filter((row) => !row.passed && row.strict)
      .map((row) => row.checkId);
    const message = `strict check(s) failed: ${verdict.failures.join(" | ")}`;
    return await finishFailed(deps, ctx, step, attempt, message, observation, durationMs, failedCheckIds);
  }

  ctx.results.set(step.id, toolResult);
  return await finishDone(deps, ctx, step, attempt, observation, durationMs);
}

// ---------------------------------------------------------------------------
// Dispatch resolution
// ---------------------------------------------------------------------------

/** How a step's action maps onto an executable target. */
type ActionDispatch =
  | { kind: "tool"; tool: ToolDefinition<unknown, unknown> }
  | { kind: "reason" }
  | { kind: "unknown" };

/**
 * Resolve a step action to its executable target.
 *
 * Precedence (Spec §3.1 plan schema note: "tool name, `llm.reason`, or
 * `skill.<name>` marker consumed by executor"):
 * 1. the tool registry — covers built-ins, MCP tools, AND `skill.<name>`
 *    markers whose executor the runtime registered as a tool;
 * 2. the built-in `llm.reason` gateway marker (when NOT registered as a
 *    tool — registering wins, so runtimes keep full control);
 * 3. anything else is unknown and fails the step.
 *
 * @param step - the step being dispatched.
 * @param deps - executor deps (registry access).
 */
function resolveDispatch(step: PlanStep, deps: ExecutorDeps): ActionDispatch {
  const tool = deps.registry.get(step.action);
  if (tool) return { kind: "tool", tool };
  if (step.action === "llm.reason") return { kind: "reason" };
  return { kind: "unknown" };
}

/** Higher of step and tool risk — the JIT prompt threshold (Spec §4.2). */
function effectiveRisk(stepRisk: RiskLevel, toolRisk: RiskLevel): RiskLevel {
  const order: Record<RiskLevel, number> = { low: 0, medium: 1, high: 2 };
  return order[stepRisk] >= order[toolRisk] ? stepRisk : toolRisk;
}

// ---------------------------------------------------------------------------
// Invocations (tool + gateway)
// ---------------------------------------------------------------------------

/** Standard tool invocation through its Zod-validated execute(). */
async function invokeTool(
  step: PlanStep,
  attempt: number,
  tool: ToolDefinition<unknown, unknown>,
  args: Record<string, unknown>,
  authorization: ToolAuthorization,
  deps: ExecutorDeps,
  ctx: StepRunContext,
): Promise<ToolResult<unknown>> {
  // Light pre-validation: plan validation already checked args WITH $refs
  // allowed; here the refs are bound, so a schema violation means a ref
  // resolved to the wrong shape — fail before invoking, with a precise error.
  const parsed = tool.schema.safeParse(args);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "args.invalid",
        message: `bound args fail ${tool.name} schema: ${parsed.error.issues
          .map((i) => `${i.path.join(".")}: ${i.message}`)
          .join("; ")}`,
      },
    };
  }

  const toolCtx: ToolContext = {
    runId: deps.runId,
    workspaceRoot: deps.workspaceRoot,
    principal: deps.principal,
    authorization,
    log: deps.log,
    signal: ctx.signal,
  };
  deps.log.debug("tool invoke", { tool: tool.name, stepId: step.id, attempt });
  return tool.execute(parsed.data, toolCtx);
}

/**
 * Normalized `llm.reason` args — the marker's argument contract.
 *
 * | Arg | Type | Meaning |
 * |-----|------|---------|
 * | `prompt` | string (required) | the reasoning task, verbatim user message |
 * | `system` | string (optional) | system message (role instructions) |
 * | `maxTokens` | number (optional) | forwarded to the gateway |
 * | `temperature` | number (optional) | forwarded to the gateway |
 */
export interface ReasonRequestArgs {
  prompt: string;
  system?: string;
  maxTokens?: number;
  temperature?: number;
}

/**
 * Parse + validate `llm.reason` args against the marker's contract.
 * Unknown keys are ignored (forward-compatibility); a missing/empty prompt
 * or non-number optionals return an errors.invalid Result, which the caller
 * turns into an `args.invalid` tool failure.
 *
 * @param args - the bound step args.
 * @returns the normalized args, or a validation error message.
 */
export function parseReasonArgs(args: Readonly<Record<string, unknown>>): { ok: true; value: ReasonRequestArgs } | { ok: false; error: string } {
  const prompt = args["prompt"];
  if (typeof prompt !== "string" || prompt.length === 0) {
    return { ok: false, error: "llm.reason requires a non-empty string arg `prompt`" };
  }
  const system = args["system"];
  if (system !== undefined && typeof system !== "string") {
    return { ok: false, error: "llm.reason arg `system` must be a string when present" };
  }
  const maxTokens = args["maxTokens"];
  if (maxTokens !== undefined && typeof maxTokens !== "number") {
    return { ok: false, error: "llm.reason arg `maxTokens` must be a number when present" };
  }
  const temperature = args["temperature"];
  if (temperature !== undefined && typeof temperature !== "number") {
    return { ok: false, error: "llm.reason arg `temperature` must be a number when present" };
  }
  return {
    ok: true,
    value: {
      prompt,
      ...(typeof system === "string" && system.length > 0 ? { system } : {}),
      ...(typeof maxTokens === "number" ? { maxTokens } : {}),
      ...(typeof temperature === "number" ? { temperature } : {}),
    },
  };
}

/**
 * Gateway invocation for the `llm.reason` marker.
 *
 * Model class escalates on retry (Spec §4.1 difficulty escalation): attempt 1
 * routes to the SMALL model via task `reason`; a second attempt upgrades to
 * the BIG model. Args follow the {@link ReasonRequestArgs} contract.
 */
async function invokeReason(
  step: PlanStep,
  attempt: number,
  args: Record<string, unknown>,
  deps: ExecutorDeps,
  ctx: StepRunContext,
): Promise<ToolResult<unknown>> {
  const parsed = parseReasonArgs(args);
  if (!parsed.ok) {
    return { ok: false, error: { code: "args.invalid", message: parsed.error } };
  }
  const { prompt, system, maxTokens, temperature } = parsed.value;
  const messages =
    system !== undefined
      ? [
          { role: "system" as const, content: system },
          { role: "user" as const, content: prompt },
        ]
      : [{ role: "user" as const, content: prompt }];

  const response = await deps.gateway.call({
    modelClass: attempt >= 2 ? "big" : "small",
    task: "reason",
    messages,
    maxTokens,
    temperature,
    cacheGroup: `reason:${deps.runId}:${step.id}`,
    note: `executor step ${step.id} (attempt ${attempt})`,
    signal: ctx.signal,
  });

  if (!response.ok) {
    return {
      ok: false,
      error: {
        code: `gateway.${response.failure.kind}`,
        message: response.failure.message,
        details: { stepId: step.id, attempt },
      },
    };
  }
  return {
    ok: true,
    result: {
      text: typeof response.response.output === "string" ? response.response.output : response.response.text,
      model: response.response.model,
      provider: response.response.provider,
    },
    meta: {
      durationMs: response.response.durationMs,
      usage: response.response.usage,
      attempts: response.response.attempts,
    },
  };
}

/** Read `durationMs` out of a tool result's meta (gateway path sets it). */
function metaDurationOf(result: ToolResult<unknown>): number | undefined {
  const value = result.meta?.["durationMs"];
  return typeof value === "number" ? value : undefined;
}

/** Parse the injected ISO clock into epoch ms; null when unparseable. */
function parseClockMs(iso: string): number | null {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Run one invocation under a timeout, measuring duration with the injected
 * clock (parsed epoch ms — the engine never calls `Date.now` directly,
 * CONVENTIONS §5). Falls back to the tool-reported meta duration when the
 * clock string is not wall-parseable, and to 0 as a last resort.
 */
async function timedInvocation(
  invocation: Promise<ToolResult<unknown>>,
  timeoutMs: number,
  step: PlanStep,
  attempt: number,
  deps: ExecutorDeps,
): Promise<{ result: ToolResult<unknown>; durationMs: number }> {
  const startedMs = parseClockMs(deps.clock());
  const result = await withTimeout(
    invocation,
    timeoutMs,
    `${step.action} (step ${step.id}, attempt ${attempt})`,
  );
  const endedMs = parseClockMs(deps.clock());
  const clocked =
    startedMs !== null && endedMs !== null && endedMs >= startedMs ? endedMs - startedMs : null;
  return { result, durationMs: clocked ?? metaDurationOf(result) ?? 0 };
}

// ---------------------------------------------------------------------------
// Outcome emission helpers
// ---------------------------------------------------------------------------

/** Emit `step.outcome` + todo mark for a DONE step and record its result ref. */
async function finishDone(
  deps: ExecutorDeps,
  ctx: StepRunContext,
  step: PlanStep,
  attempt: number,
  observation: Observation,
  durationMs: number,
): Promise<StepOutcome> {
  await deps.events["step.outcome"]({
    stepId: step.id,
    status: "done",
    attempts: attempt,
    durationMs,
  });
  await ctx.todo.syncStepStatus(step.id, "done", todoIoFor(deps));
  return {
    stepId: step.id,
    status: "done",
    attempts: attempt,
    durationMs,
    resultDigest: observation.digest,
    resultRef: observation.resultRef ?? undefined,
  };
}

/**
 * Emit `step.outcome` + todo mark for a FAILED step.
 *
 * `failedCheckIds` distinguishes check failures (the tool ran, acceptance
 * criteria missed — replan kind `check_failed`) from tool failures
 * (kind `tool_failed`); the retry policy consumes the distinction.
 */
async function finishFailed(
  deps: ExecutorDeps,
  ctx: StepRunContext,
  step: PlanStep,
  attempt: number,
  error: string,
  observation: Observation | undefined,
  durationMs: number | undefined,
  failedCheckIds?: string[],
): Promise<StepOutcome> {
  await deps.events["step.outcome"]({
    stepId: step.id,
    status: "failed",
    attempts: attempt,
    error: oneLineDigest(error, 300),
    durationMs,
  });
  await ctx.todo.syncStepStatus(step.id, "failed", todoIoFor(deps));
  return {
    stepId: step.id,
    status: "failed",
    attempts: attempt,
    error: oneLineDigest(error, 300),
    durationMs,
    resultDigest: observation?.digest,
    resultRef: observation?.resultRef ?? undefined,
    ...(failedCheckIds !== undefined && failedCheckIds.length > 0 ? { failedCheckIds } : {}),
  };
}

/** Emit `step.outcome` + todo mark for a SKIPPED step (gate denial). */
async function finishSkipped(
  deps: ExecutorDeps,
  ctx: StepRunContext,
  step: PlanStep,
  attempt: number,
  reason: string,
): Promise<StepOutcome> {
  await deps.events["step.outcome"]({
    stepId: step.id,
    status: "skipped",
    attempts: attempt,
    error: oneLineDigest(reason, 300),
  });
  await ctx.todo.syncStepStatus(step.id, "skipped", todoIoFor(deps));
  return {
    stepId: step.id,
    status: "skipped",
    attempts: attempt,
    error: oneLineDigest(reason, 300),
  };
}

/** Emit `step.binding_resolved` with undefined `resolvedTo` fields stripped. */
async function emitBindingResolved(
  deps: ExecutorDeps,
  stepId: string,
  report: BindingReportEntry[],
): Promise<void> {
  await deps.events["step.binding_resolved"]({
    stepId,
    bindings: report.map((entry) => ({
      ref: entry.ref,
      status: entry.status,
      ...(entry.resolvedTo !== undefined ? { resolvedTo: entry.resolvedTo } : {}),
    })),
  });
}

/**
 * Journal a human-in-the-loop permission decision into the approvals store
 * (audit trail for the trust-ratchet dashboard).
 *
 * ⚠️ SECRET SAFETY (CONVENTIONS §6): `argsJson` carries the args DIGEST only —
 * the executor never persists raw args (redaction is governance's job and
 * runs inside the gate, not here). The deterministic questionId
 * `<runId>:<stepId>:<attempt>:<tool>` makes the record idempotent.
 */
async function journalApprovalAudit(
  deps: ExecutorDeps,
  step: PlanStep,
  attempt: number,
  toolName: string,
  argsDigest: string,
  choice: Exclude<PermissionChoice, "allow_session" | "allow_always_rule">,
  riskLevel: RiskLevel,
): Promise<void> {
  const questionId = `${deps.runId}:${step.id}:${attempt}:${toolName}`;
  const options: PermissionChoice[] = ["allow_once", "allow_session", "allow_always_rule", "deny"];
  try {
    await deps.approvals.create({
      questionId,
      runId: deps.runId,
      tool: toolName,
      argsPreview: { argsDigest },
      riskLevel,
      consequence: `JIT permission for step ${step.id} (${step.title}); audit record — the gate owns the live prompt`,
      options,
      argsJson: stableStringify({ argsDigest }),
    });
    await deps.approvals.resolve(questionId, choice, deps.clock());
  } catch (error) {
    // Audit journaling is best-effort: a storage hiccup must not fail the
    // step the user just made a decision about.
    deps.log.warn("approval audit journaling failed", {
      questionId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** Checkpoint IO bundle assembled from executor deps. */
function checkpointIoFor(deps: ExecutorDeps): CheckpointIo {
  return {
    fs: deps.fs,
    checkpoints: deps.checkpoints,
    artifacts: deps.artifacts,
    events: deps.events,
    clock: deps.clock,
    config: deps.config,
    journalPaths: () => deps.journal.list(),
  };
}

/** Todo IO bundle assembled from executor deps. */
function todoIoFor(deps: ExecutorDeps): TodoIo {
  return { fs: deps.fs, events: deps.events, clock: deps.clock };
}

/** Stable 16-char digest of bound args (payload field `boundArgsDigest`). */
function fnvArgsDigest(args: Record<string, unknown>): string {
  return contentFingerprint(stableStringify(args));
}

/** Would the retry policy retry this failure? (payload field `willRetry`.) */
function willRetry(deps: ExecutorDeps, step: PlanStep, attempt: number, error: string): boolean {
  return (
    shouldRetry(step, { stepId: step.id, status: "failed", attempts: attempt, error }, deps.config.maxStepAttempts)
      .action === "retry"
  );
}
