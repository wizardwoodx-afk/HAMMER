/**
 * Span builders following the OpenTelemetry GenAI semantic conventions
 * (Spec §4.3 C3), plus Work custom attributes.
 *
 * Attribute names are EXACTLY the convention spellings — consumers (Langfuse,
 * OTel collectors, the in-app console) key on them verbatim:
 * `gen_ai.operation.name`, `gen_ai.system`, `gen_ai.request.model`,
 * `gen_ai.request.max_tokens`, `gen_ai.usage.input_tokens`,
 * `gen_ai.usage.output_tokens`, `gen_ai.response.id`, `gen_ai.response.model`,
 * `tool.name`, `tool.type`, `error.type`, and the customs `cowork.run_id`,
 * `cowork.step_id`, `cowork.cache_group`, `cowork.prompt_digest`,
 * `cowork.cost_usd`, `cowork.cached_input_tokens`.
 *
 * Every mapper is pure: (event payload, span context) → {@link Span}. Span
 * ids are deterministic (`span_<seq>_<n>`) so identical event logs produce
 * identical trace trees on every machine (CONVENTIONS §4).
 */

import type {
  ContextAssembledData,
  ContextCompactedData,
  ModelCallCompletedData,
  ModelCallFailedData,
  ModelCallStartedData,
  PermissionAutoData,
  PermissionDeniedData,
  PermissionRequestedData,
  PermissionRespondedData,
  PlanProposedData,
  RunStartedData,
  Span,
  SpanContext,
  SpanEvent,
  StepChecksEvaluatedData,
  StepDispatchedData,
  StepEventData,
  StepObservationData,
  StepOutcomeData,
  StepToolInvokedData,
  ToolEventData,
  ToolFailedData,
  ToolSucceededData,
} from "./types";

// ---------------------------------------------------------------------------
// Attribute vocabulary (GenAI semantic conventions + Work customs)
// ---------------------------------------------------------------------------

/** GenAI semantic-convention attribute names, verbatim. */
export const GENAI_ATTR = {
  operationName: "gen_ai.operation.name",
  system: "gen_ai.system",
  requestModel: "gen_ai.request.model",
  requestMaxTokens: "gen_ai.request.max_tokens",
  usageInputTokens: "gen_ai.usage.input_tokens",
  usageOutputTokens: "gen_ai.usage.output_tokens",
  responseId: "gen_ai.response.id",
  responseModel: "gen_ai.response.model",
  toolName: "tool.name",
  toolType: "tool.type",
  errorType: "error.type",
} as const;

/** Work custom attribute names, verbatim. */
export const COWORK_ATTR = {
  runId: "cowork.run_id",
  stepId: "cowork.step_id",
  cacheGroup: "cowork.cache_group",
  promptDigest: "cowork.prompt_digest",
  costUsd: "cowork.cost_usd",
  cachedInputTokens: "cowork.cached_input_tokens",
} as const;

/** All attribute names this module emits (docs + test assertions). */
export const SEMANTIC_ATTRIBUTE_NAMES: readonly string[] = [
  ...Object.values(GENAI_ATTR),
  ...Object.values(COWORK_ATTR),
];

/** Tool-type value for registry tools (function-style, in-process). */
export const TOOL_TYPE = "code";

/** Name of the synthetic per-run root span. */
export const RUN_ROOT_SPAN_NAME = "run";

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/** Deterministic span id from the source event seq + per-event index. */
export function spanIdFor(ctx: SpanContext): string {
  return `span_${ctx.seq}_${ctx.n ?? 1}`;
}

/** ISO timestamp `ms` before `iso` (clamped: parse failures pass through). */
export function isoMinusMs(iso: string, ms: number): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t) || !Number.isFinite(ms) || ms < 0) return iso;
  return new Date(t - Math.round(ms)).toISOString();
}

/** Start a span with common run-id stamping. */
function baseSpan(
  ctx: SpanContext,
  name: string,
  attributes: Span["attributes"],
  events: SpanEvent[],
): Span {
  const attrs: Span["attributes"] = { ...attributes };
  if (ctx.runId !== undefined) attrs[COWORK_ATTR.runId] = ctx.runId;
  const span: Span = {
    spanId: spanIdFor(ctx),
    name,
    startedAt: ctx.at,
    attributes: attrs,
    status: "unset",
    events: [...events],
  };
  if (ctx.parentId !== undefined) span.parentId = ctx.parentId;
  return span;
}

/** Close a span: stamp end time, duration and status (immutable). */
function close(span: Span, at: string, status: Span["status"], extraEvents: SpanEvent[]): Span {
  const startedAt = Date.parse(span.startedAt);
  const endedAt = Date.parse(at);
  const next: Span = {
    ...span,
    endedAt: at,
    status,
    events: [...span.events, ...extraEvents],
  };
  if (Number.isFinite(startedAt) && Number.isFinite(endedAt) && endedAt >= startedAt) {
    next.durationMs = endedAt - startedAt;
  }
  return next;
}

/** Merge attributes (right wins) immutably. */
export function mergeAttrs(base: Span["attributes"], patch: Span["attributes"]): Span["attributes"] {
  return { ...base, ...patch };
}

// ---------------------------------------------------------------------------
// Model call spans
// ---------------------------------------------------------------------------

/** Response-side attributes for a completed model call. */
function modelCompletionAttrs(payload: ModelCallCompletedData): Span["attributes"] {
  return {
    [GENAI_ATTR.responseId]: payload.callId,
    [GENAI_ATTR.responseModel]: payload.model,
    [GENAI_ATTR.system]: payload.provider,
    [GENAI_ATTR.usageInputTokens]: payload.inputTokens,
    [GENAI_ATTR.usageOutputTokens]: payload.outputTokens,
    [COWORK_ATTR.cachedInputTokens]: payload.cachedInputTokens,
    [COWORK_ATTR.costUsd]: roundUsd(payload.costUsd),
    [COWORK_ATTR.promptDigest]: payload.promptDigest,
  };
}

/**
 * Span for `model.call_started` — request-side attributes, status unset
 * (the completed event closes it via {@link applyModelCallCompletion}).
 *
 * @param payload - catalog payload: callId, modelClass, task, model,
 *   provider, optional cacheGroup.
 * @param ctx - span context; `ctx.maxTokens` is stamped as
 *   `gen_ai.request.max_tokens` when the caller knows it (ledger events do
 *   not carry request options today).
 */
export function spanFromModelCallStarted(payload: ModelCallStartedData, ctx: SpanContext): Span {
  const attrs: Span["attributes"] = {
    [GENAI_ATTR.operationName]: payload.task,
    [GENAI_ATTR.system]: payload.provider,
    [GENAI_ATTR.requestModel]: payload.model,
  };
  if (payload.cacheGroup !== undefined) attrs[COWORK_ATTR.cacheGroup] = payload.cacheGroup;
  if (ctx.maxTokens !== undefined) attrs[GENAI_ATTR.requestMaxTokens] = ctx.maxTokens;
  return baseSpan(ctx, `model ${payload.task}`, attrs, [{ name: "started", at: ctx.at }]);
}

/**
 * Span for `model.call_completed` — response-side attributes with usage,
 * cost and prompt digest. Started-at is derived as `at - durationMs` so the
 * span stands alone when the matching start event was never ingested
 * (mid-run attach).
 *
 * @param payload - catalog payload: usage, cost, attempts, prompt digest.
 * @param ctx - span context.
 */
export function spanFromModelCallCompleted(
  payload: ModelCallCompletedData,
  ctx: SpanContext,
): Span {
  const span = baseSpan(ctx, `model call ${payload.callId}`, modelCompletionAttrs(payload), [
    { name: "completed", at: ctx.at },
  ]);
  const derived = { ...span, startedAt: isoMinusMs(ctx.at, payload.durationMs) };
  return close(derived, ctx.at, "ok", []);
}

/**
 * Apply a `model.call_completed` payload to the span opened by the matching
 * `model.call_started`: merged attributes, the REAL start time preserved,
 * status ok.
 *
 * @param base - the open span from `model.call_started`.
 * @param payload - the completion payload.
 * @param at - completion timestamp.
 */
export function applyModelCallCompletion(
  base: Span,
  payload: ModelCallCompletedData,
  at: string,
): Span {
  const merged: Span = {
    ...base,
    attributes: mergeAttrs(base.attributes, modelCompletionAttrs(payload)),
    events: [...base.events, { name: "completed", at }],
  };
  return close(merged, at, "ok", []);
}

/**
 * Apply a `model.call_failed` payload: close the span with `error.type`.
 *
 * @param base - the open span from `model.call_started`.
 * @param payload - catalog payload: kind, message, attempts.
 * @param at - failure timestamp.
 */
export function applyModelCallFailure(
  base: Span,
  payload: ModelCallFailedData,
  at: string,
): Span {
  const attrs = { ...base.attributes, [GENAI_ATTR.errorType]: payload.kind };
  const merged: Span = {
    ...base,
    attributes: attrs,
    events: [...base.events, { name: `failed:${payload.kind}`, at }],
  };
  return close(merged, at, "error", []);
}

/**
 * Span for a failed model call (from `model.call_failed`) — stands alone
 * when no start event was ingested; `applyModelCallFailure` handles the
 * paired case.
 *
 * @param payload - catalog payload: callId, kind, message, attempts.
 * @param ctx - span context.
 */
export function spanFromModelCallFailed(
  payload: ModelCallFailedData,
  ctx: SpanContext,
): Span {
  const attrs: Span["attributes"] = {
    [GENAI_ATTR.responseId]: payload.callId,
    [GENAI_ATTR.errorType]: payload.kind,
  };
  const span = baseSpan(ctx, `model call ${payload.callId} failed`, attrs, [
    { name: `failed:${payload.kind}`, at: ctx.at },
  ]);
  return close(span, ctx.at, "error", []);
}

// ---------------------------------------------------------------------------
// Tool spans
// ---------------------------------------------------------------------------

/** Tool lifecycle kinds that map to spans. */
export type ToolLifecycleKind = "invoked" | "succeeded" | "failed" | "denied";

/** Tool attributes shared by every lifecycle kind. */
function toolBaseAttrs(payload: ToolEventData): Span["attributes"] {
  const attrs: Span["attributes"] = {
    [GENAI_ATTR.toolName]: payload.tool,
    [GENAI_ATTR.toolType]: TOOL_TYPE,
  };
  if (payload.stepId !== undefined) attrs[COWORK_ATTR.stepId] = payload.stepId;
  return attrs;
}

/**
 * Span for one tool lifecycle event: `tool.name` / `tool.type` attributes,
 * `cowork.step_id` when the call is step-bound, `error.type` on failure or
 * denial. `invoked` spans stay open (status unset) until an outcome event.
 *
 * @param kind - which lifecycle event this is.
 * @param payload - the catalog payload for that event.
 * @param ctx - span context.
 */
export function spanFromToolLifecycle(
  kind: ToolLifecycleKind,
  payload: ToolEventData,
  ctx: SpanContext,
): Span {
  const attrs = toolBaseAttrs(payload);

  if (kind === "invoked") {
    return baseSpan(ctx, `tool ${payload.tool}`, attrs, [{ name: "invoked", at: ctx.at }]);
  }
  if (kind === "succeeded") {
    const succeeded = payload as ToolSucceededData;
    const span = baseSpan(ctx, `tool ${payload.tool}`, attrs, [{ name: "succeeded", at: ctx.at }]);
    const derived = { ...span, startedAt: isoMinusMs(ctx.at, succeeded.durationMs) };
    return close(derived, ctx.at, "ok", []);
  }
  if (kind === "failed") {
    const failed = payload as ToolFailedData;
    attrs[GENAI_ATTR.errorType] = failed.code;
    const span = baseSpan(ctx, `tool ${payload.tool}`, attrs, [{ name: "failed", at: ctx.at }]);
    return close(span, ctx.at, "error", []);
  }
  // kind === "denied": the payload carries only tool/stepId/reason — the
  // error.type is the stable permission-denied marker, not payload-derived.
  attrs[GENAI_ATTR.errorType] = "permission.denied";
  const span = baseSpan(ctx, `tool ${payload.tool}`, attrs, [{ name: "denied", at: ctx.at }]);
  return close(span, ctx.at, "error", []);
}

/**
 * Apply a tool outcome to the span opened by `tool.invoked`, merging the
 * outcome's attributes (error.type, step binding) into the open span.
 *
 * @param base - the open span from `tool.invoked`.
 * @param kind - outcome kind.
 * @param payload - the outcome payload.
 * @param at - outcome timestamp.
 */
export function applyToolOutcome(
  base: Span,
  kind: Exclude<ToolLifecycleKind, "invoked">,
  payload: ToolEventData,
  at: string,
): Span {
  const attrs = toolBaseAttrs(payload);
  const status: Span["status"] = kind === "succeeded" ? "ok" : "error";
  let eventName: string;
  if (kind === "succeeded") {
    eventName = "succeeded";
  } else if (kind === "failed") {
    attrs[GENAI_ATTR.errorType] = (payload as ToolFailedData).code;
    eventName = "failed";
  } else {
    attrs[GENAI_ATTR.errorType] = "permission.denied";
    eventName = "denied";
  }
  const merged: Span = {
    ...base,
    name: base.name.startsWith("tool ") ? base.name : `tool ${payload.tool}`,
    attributes: mergeAttrs(base.attributes, attrs),
    events: [...base.events, { name: eventName, at }],
  };
  const closed = close(merged, at, status, []);
  if (kind === "succeeded") {
    const durationMs = (payload as ToolSucceededData).durationMs;
    if (Number.isFinite(durationMs) && durationMs >= 0) closed.durationMs = durationMs;
  }
  return closed;
}

// ---------------------------------------------------------------------------
// Step spans
// ---------------------------------------------------------------------------

/** Step event kinds that map to spans. */
export type StepEventKind = "dispatched" | "tool_invoked" | "observation" | "checks" | "outcome";

/**
 * Span for one step event. `dispatched` opens the step span that model and
 * tool spans nest under; `outcome` closes it (via {@link applyStepOutcome});
 * observation and checks are self-closing children.
 *
 * @param kind - which step event this is.
 * @param payload - the catalog payload for that event.
 * @param ctx - span context.
 */
export function spanFromStepEvent(
  kind: StepEventKind,
  payload: StepEventData,
  ctx: SpanContext,
): Span {
  const stepId = payload.stepId;
  const attrs: Span["attributes"] = { [COWORK_ATTR.stepId]: stepId };

  if (kind === "dispatched") {
    attrs[GENAI_ATTR.toolName] = (payload as StepDispatchedData).tool;
    return baseSpan(ctx, `step ${stepId}`, attrs, [{ name: "dispatched", at: ctx.at }]);
  }
  if (kind === "tool_invoked") {
    attrs[GENAI_ATTR.toolName] = (payload as StepToolInvokedData).tool;
    return baseSpan(ctx, `step ${stepId} tool`, attrs, [{ name: "tool_invoked", at: ctx.at }]);
  }
  if (kind === "observation") {
    const observation = payload as StepObservationData;
    attrs[GENAI_ATTR.toolName] = observation.tool;
    const span = baseSpan(ctx, `step ${stepId} observation`, attrs, [
      { name: observation.ok ? "observation:ok" : "observation:failed", at: ctx.at },
    ]);
    const derived = { ...span, startedAt: isoMinusMs(ctx.at, observation.durationMs) };
    return close(derived, ctx.at, observation.ok ? "ok" : "error", []);
  }
  if (kind === "checks") {
    const checks = payload as StepChecksEvaluatedData;
    const passed = checks.results.filter((r) => r.passed).length;
    const span = baseSpan(ctx, `step ${stepId} checks`, attrs, [
      { name: `checks ${passed}/${checks.results.length}`, at: ctx.at },
    ]);
    return close(span, ctx.at, checks.allPassed ? "ok" : "error", []);
  }
  const outcome = payload as StepOutcomeData;
  attrs["step.status"] = outcome.status;
  if (outcome.durationMs !== undefined) attrs["step.duration_ms"] = outcome.durationMs;
  const span = baseSpan(ctx, `step ${stepId}`, attrs, [
    { name: `outcome:${outcome.status}`, at: ctx.at },
  ]);
  const status: Span["status"] =
    outcome.status === "done" ? "ok" : outcome.status === "failed" ? "error" : "unset";
  let derived = span;
  if (outcome.durationMs !== undefined && Number.isFinite(outcome.durationMs)) {
    derived = { ...span, startedAt: isoMinusMs(ctx.at, outcome.durationMs) };
  }
  return close(derived, ctx.at, status, []);
}

/**
 * Apply a `step.outcome` payload to the open step span from
 * `step.dispatched`. The payload duration is authoritative when present.
 *
 * @param base - the open step span.
 * @param payload - the outcome payload.
 * @param at - outcome timestamp.
 */
export function applyStepOutcome(base: Span, payload: StepOutcomeData, at: string): Span {
  const attrs: Span["attributes"] = {
    [COWORK_ATTR.stepId]: payload.stepId,
    "step.status": payload.status,
  };
  if (payload.durationMs !== undefined) attrs["step.duration_ms"] = payload.durationMs;
  const status: Span["status"] =
    payload.status === "done" ? "ok" : payload.status === "failed" ? "error" : "unset";
  const merged: Span = {
    ...base,
    name: base.name.startsWith("step ") ? base.name : `step ${payload.stepId}`,
    attributes: mergeAttrs(base.attributes, attrs),
    events: [...base.events, { name: `outcome:${payload.status}`, at }],
  };
  const closed = close(merged, at, status, []);
  if (payload.durationMs !== undefined) closed.durationMs = payload.durationMs;
  return closed;
}

// ---------------------------------------------------------------------------
// Run root, plan, context, permission spans
// ---------------------------------------------------------------------------

/**
 * The synthetic run root span (from `run.started`) — everything else in the
 * run nests under it. The goal is deliberately NOT an attribute: spans carry
 * measurements, not content (the goal lives in the TraceView header).
 *
 * @param payload - run.started payload.
 * @param ctx - span context.
 */
export function spanFromRunStarted(payload: RunStartedData, ctx: SpanContext): Span {
  void payload;
  return baseSpan(ctx, RUN_ROOT_SPAN_NAME, {}, [{ name: "started", at: ctx.at }]);
}

/**
 * Close the run root span on a terminal event (`run.completed`,
 * `run.failed`, `run.interrupted`).
 *
 * @param base - the open root span.
 * @param kind - which terminal event fired.
 * @param at - terminal timestamp.
 */
export function applyRunTerminal(
  base: Span,
  kind: "completed" | "failed" | "interrupted",
  at: string,
): Span {
  const status: Span["status"] = kind === "completed" ? "ok" : "error";
  return close(base, at, status, [{ name: kind, at }]);
}

/**
 * Self-closing span for `plan.proposed` (the planner's own duration).
 *
 * @param payload - plan.proposed payload (durationMs is authoritative).
 * @param ctx - span context.
 */
export function spanFromPlanProposed(payload: PlanProposedData, ctx: SpanContext): Span {
  const attrs: Span["attributes"] = {
    "plan.model_used": payload.modelUsed,
    "plan.digest": payload.planDigest,
  };
  const span = baseSpan(ctx, "plan", attrs, [{ name: "proposed", at: ctx.at }]);
  const derived = { ...span, startedAt: isoMinusMs(ctx.at, payload.durationMs) };
  return close(derived, ctx.at, "ok", []);
}

/**
 * Self-closing span for `context.assembled` — carries the prompt digest and
 * cache group (U5 stable-prefix enforcement evidence).
 *
 * @param payload - context.assembled payload.
 * @param ctx - span context.
 */
export function spanFromContextAssembled(payload: ContextAssembledData, ctx: SpanContext): Span {
  const attrs: Span["attributes"] = {
    "context.tokens": payload.tokens,
    [COWORK_ATTR.promptDigest]: payload.promptDigest,
  };
  if (payload.cacheGroup !== undefined) attrs[COWORK_ATTR.cacheGroup] = payload.cacheGroup;
  const span = baseSpan(ctx, "context assembled", attrs, [{ name: "assembled", at: ctx.at }]);
  return close(span, ctx.at, "ok", []);
}

/**
 * Self-closing span for `context.compacted` — the compaction savings.
 *
 * @param payload - context.compacted payload.
 * @param ctx - span context.
 */
export function spanFromContextCompacted(payload: ContextCompactedData, ctx: SpanContext): Span {
  const attrs: Span["attributes"] = {
    "context.saved_tokens": payload.savedTokensEstimate,
    "context.cutoff_seq": payload.cutoffEventSeq,
  };
  const span = baseSpan(ctx, "context compacted", attrs, [{ name: "compacted", at: ctx.at }]);
  return close(span, ctx.at, "ok", []);
}

/** The union of permission payloads carrying a tool name. */
export type PermissionToolEventData =
  | PermissionRequestedData
  | PermissionAutoData
  | PermissionDeniedData;

/**
 * Span for a permission event that carries a tool name: `requested` opens
 * (status unset — human think-time IS the span duration), `auto` and
 * `denied` are self-closing.
 *
 * @param kind - which permission event this is.
 * @param payload - the catalog payload.
 * @param ctx - span context.
 */
export function spanFromPermissionEvent(
  kind: "requested" | "auto" | "denied",
  payload: PermissionToolEventData,
  ctx: SpanContext,
): Span {
  const attrs: Span["attributes"] = { [GENAI_ATTR.toolName]: payload.tool };

  if (kind === "requested") {
    attrs["permission.risk_level"] = (payload as PermissionRequestedData).riskLevel;
    return baseSpan(ctx, `permission ${payload.tool}`, attrs, [
      { name: "requested", at: ctx.at },
    ]);
  }
  if (kind === "auto") {
    const auto = payload as PermissionAutoData;
    attrs["permission.mode"] = auto.mode;
    if (auto.ruleId !== undefined) attrs["permission.rule_id"] = auto.ruleId;
    const span = baseSpan(ctx, `permission ${payload.tool}`, attrs, [
      { name: `auto:${auto.mode}`, at: ctx.at },
    ]);
    return close(span, ctx.at, "ok", []);
  }
  const denied = payload as PermissionDeniedData;
  attrs[GENAI_ATTR.errorType] = denied.code;
  const span = baseSpan(ctx, `permission ${payload.tool}`, attrs, [
    { name: "denied", at: ctx.at },
  ]);
  return close(span, ctx.at, "error", []);
}

/**
 * Stand-alone span for `permission.responded` (no matching request seen).
 * The catalog payload carries no tool name, so the caller supplies the label.
 *
 * @param payload - catalog payload: questionId, choice, at.
 * @param tool - display label for the span name.
 * @param ctx - span context.
 */
export function spanFromPermissionResponse(
  payload: PermissionRespondedData,
  tool: string,
  ctx: SpanContext,
): Span {
  const attrs: Span["attributes"] = {
    [GENAI_ATTR.toolName]: tool,
    "permission.choice": payload.choice,
  };
  const span = baseSpan(ctx, `permission ${tool}`, attrs, [
    { name: `responded:${payload.choice}`, at: ctx.at },
  ]);
  const derived = { ...span, startedAt: payload.at };
  return close(derived, ctx.at, payload.choice === "deny" ? "error" : "ok", []);
}

/** Round USD to 6 decimals (attribute determinism). */
function roundUsd(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}
