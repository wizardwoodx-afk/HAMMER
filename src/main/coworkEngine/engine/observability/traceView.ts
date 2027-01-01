/**
 * The TraceView projection (Spec §4.3 C3 + §5.3 U3 replay scrubber).
 *
 * `projectRun` is a PURE fold over the run's event stream: no ledger
 * import, no side effects, structural types only. It produces everything
 * the Trace view renders — header, phase bands (planning / approval /
 * executing / verifying), correlated model calls (started carries the task,
 * completed carries usage), tool call pairs, permission decisions, check
 * results and errors — and powers the replay scrubber, which re-runs the
 * fold over a prefix of the log for time-travel debugging.
 */

import type { TraceEventLike } from "./types";
import { payloadOf } from "./types";
import type {
  ErrorRaisedData,
  ModelCallCompletedData,
  ModelCallFailedData,
  ModelCallStartedData,
  PermissionAutoData,
  PermissionDeniedData,
  PermissionRequestedData,
  PermissionRespondedData,
  RunFailedData,
  RunStartedData,
  RunStatusChangedData,
  StepChecksEvaluatedData,
  ToolDeniedData,
  ToolEventData,
  ToolFailedData,
  ToolInvokedData,
  ToolSucceededData,
} from "./types";

// ---------------------------------------------------------------------------
// Projection shapes
// ---------------------------------------------------------------------------

/** Run header strip. */
export interface RunProjectionHeader {
  runId: string;
  goal: string;
  status: string;
  startedAt: string | null;
  endedAt: string | null;
}

/** One phase band on the trace timeline. */
export interface PhaseSpan {
  kind: "planning" | "approval" | "executing" | "verifying";
  /** Seq of the event that opened the phase. */
  fromSeq: number;
  /** Seq of the event that closed the phase (a transition or terminal). */
  toSeq: number;
  fromAt: string;
  toAt: string;
}

/** A model call, correlated across started/completed. */
export interface ModelCallView {
  seq: number;
  at: string;
  callId: string;
  model: string;
  /** From the matching `model.call_started`; "unknown" when never seen. */
  task: string;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  costUsd: number;
  durationMs: number;
  promptDigest: string;
}

/** A tool call, correlated across invoked/outcome. */
export interface ToolCallView {
  seq: number;
  at: string;
  tool: string;
  stepId?: string;
  attempt?: number;
  outcome: "succeeded" | "failed" | "denied" | "open";
  ok: boolean;
  durationMs?: number;
  /** Populated for failures. */
  error?: string;
}

/** A permission decision (prompt + answer, auto-approval, or denial). */
export interface PermissionView {
  seq: number;
  at: string;
  kind: "prompt" | "auto" | "denied";
  tool: string;
  riskLevel?: string;
  questionId?: string;
  /** User answer for prompts ("allow_once" | ... ); auto mode for autos. */
  choice?: string;
  reason?: string;
}

/** One check evaluation result. */
export interface CheckView {
  seq: number;
  at: string;
  stepId: string;
  checkId: string;
  kind: string;
  passed: boolean;
  strict: boolean;
  detail?: string;
}

/** One error surfaced anywhere in the run. */
export interface ErrorView {
  seq: number;
  at: string;
  /** Which event produced it (`error.raised`, `model.call_failed`, ...). */
  source: string;
  code: string;
  message: string;
}

/** The full projection the Trace view and replay scrubber render. */
export interface RunProjection {
  header: RunProjectionHeader;
  phases: PhaseSpan[];
  modelCalls: ModelCallView[];
  toolCalls: ToolCallView[];
  permissions: PermissionView[];
  checks: CheckView[];
  errors: ErrorView[];
}

// ---------------------------------------------------------------------------
// Phase mapping
// ---------------------------------------------------------------------------

/** Map a run status to a phase kind; null for statuses with no band. */
function phaseOf(status: string): PhaseSpan["kind"] | null {
  switch (status) {
    case "planning":
      return "planning";
    case "awaiting_plan_approval":
      return "approval";
    case "executing":
    case "awaiting_permission":
    case "compacting":
      return "executing";
    case "verifying":
      return "verifying";
    default:
      // queued / paused — no band of their own; they close the current one.
      return null;
  }
}

// ---------------------------------------------------------------------------
// The fold
// ---------------------------------------------------------------------------

/** Mutable fold state (the projection is built in one pass). */
interface FoldState {
  header: RunProjectionHeader;
  phases: PhaseSpan[];
  current: { kind: PhaseSpan["kind"]; fromSeq: number; fromAt: string } | null;
  modelCalls: ModelCallView[];
  startedCalls: Map<string, { task: string; model: string; at: string; seq: number }>;
  toolCalls: ToolCallView[];
  openTools: Array<{ key: string; view: ToolCallView }>;
  permissions: PermissionView[];
  openPermissions: Map<string, PermissionView>;
  checks: CheckView[];
  errors: ErrorView[];
}

/** Close the current phase band at a boundary event. */
function closePhase(state: FoldState, seq: number, at: string): void {
  if (state.current) {
    state.phases.push({
      kind: state.current.kind,
      fromSeq: state.current.fromSeq,
      toSeq: seq,
      fromAt: state.current.fromAt,
      toAt: at,
    });
    state.current = null;
  }
}

/** Open (or extend) a phase band for a status transition. */
function transitionPhase(state: FoldState, status: string, seq: number, at: string): void {
  const kind = phaseOf(status);
  if (kind === null) {
    closePhase(state, seq, at);
    return;
  }
  if (state.current && state.current.kind === kind) return; // merge same-kind
  closePhase(state, seq, at);
  state.current = { kind, fromSeq: seq, fromAt: at };
}

/** Record an error from any of the error-bearing events. */
function pushError(
  state: FoldState,
  event: TraceEventLike,
  source: string,
  code: string,
  message: string,
): void {
  state.errors.push({ seq: event.seq, at: event.at, source, code, message });
}

/**
 * Project a run's events into the TraceView shape.
 *
 * @param events - the run's event stream (any prefix for the scrubber —
 *   partial streams simply leave bands open and tools unanswered).
 * @returns the projection; events of unknown types are ignored, malformed
 *   payloads skipped — the view degrades gracefully, never throws.
 */
export function projectRun(events: readonly TraceEventLike[]): RunProjection {
  const first = events[0];
  const state: FoldState = {
    header: {
      runId: first?.runId ?? "",
      goal: "",
      status: "planning",
      startedAt: first?.at ?? null,
      endedAt: null,
    },
    phases: [],
    current: null,
    modelCalls: [],
    startedCalls: new Map(),
    toolCalls: [],
    openTools: [],
    permissions: [],
    openPermissions: new Map(),
    checks: [],
    errors: [],
  };

  const ordered = [...events].sort((a, b) => a.seq - b.seq);

  for (const event of ordered) {
    switch (event.type) {
      case "run.started": {
        const payload = payloadOf<RunStartedData>(event);
        if (!payload) break;
        state.header.goal = payload.goal;
        state.header.status = "planning";
        state.header.startedAt = event.at;
        transitionPhase(state, "planning", event.seq, event.at);
        break;
      }
      case "run.status_changed": {
        const payload = payloadOf<RunStatusChangedData>(event);
        if (!payload) break;
        state.header.status = payload.to;
        transitionPhase(state, payload.to, event.seq, event.at);
        break;
      }
      case "run.completed": {
        state.header.status = "completed";
        state.header.endedAt = event.at;
        closePhase(state, event.seq, event.at);
        break;
      }
      case "run.failed": {
        const payload = payloadOf<RunFailedData>(event);
        state.header.status = "failed";
        state.header.endedAt = event.at;
        if (payload) {
          pushError(state, event, "run.failed", payload.code, payload.message);
        }
        closePhase(state, event.seq, event.at);
        break;
      }
      case "run.interrupted": {
        state.header.status = "interrupted";
        state.header.endedAt = event.at;
        closePhase(state, event.seq, event.at);
        break;
      }
      case "model.call_started": {
        const payload = payloadOf<ModelCallStartedData>(event);
        if (!payload) break;
        state.startedCalls.set(payload.callId, {
          task: payload.task,
          model: payload.model,
          at: event.at,
          seq: event.seq,
        });
        break;
      }
      case "model.call_completed": {
        const payload = payloadOf<ModelCallCompletedData>(event);
        if (!payload) break;
        const started = state.startedCalls.get(payload.callId);
        state.modelCalls.push({
          seq: started?.seq ?? event.seq,
          at: started?.at ?? event.at,
          callId: payload.callId,
          model: payload.model,
          task: started?.task ?? "unknown",
          inputTokens: payload.inputTokens,
          outputTokens: payload.outputTokens,
          cachedInputTokens: payload.cachedInputTokens,
          costUsd: roundUsd(payload.costUsd),
          durationMs: payload.durationMs,
          promptDigest: payload.promptDigest,
        });
        break;
      }
      case "model.call_failed": {
        const payload = payloadOf<ModelCallFailedData>(event);
        if (!payload) break;
        pushError(state, event, "model.call_failed", payload.kind, payload.message);
        break;
      }
      case "tool.invoked": {
        const payload = payloadOf<ToolInvokedData>(event);
        if (!payload) break;
        const view: ToolCallView = {
          seq: event.seq,
          at: event.at,
          tool: payload.tool,
          outcome: "open",
          ok: false,
        };
        if (payload.stepId !== undefined) view.stepId = payload.stepId;
        if (payload.attempt !== undefined) view.attempt = payload.attempt;
        state.toolCalls.push(view);
        state.openTools.push({ key: toolKey(payload.tool, payload.stepId), view });
        break;
      }
      case "tool.succeeded":
      case "tool.failed":
      case "tool.denied": {
        const payload = payloadOf<ToolEventData>(event);
        if (!payload) break;
        const idx = findOpenTool(state, payload.tool, payload.stepId);
        let view: ToolCallView;
        if (idx >= 0) {
          const entry = state.openTools[idx]!;
          state.openTools.splice(idx, 1);
          view = entry.view;
        } else {
          // Outcome without invocation (clipped replay): synthesize the row.
          view = { seq: event.seq, at: event.at, tool: payload.tool, outcome: "open", ok: false };
          if (payload.stepId !== undefined) view.stepId = payload.stepId;
          state.toolCalls.push(view);
        }
        if (event.type === "tool.succeeded") {
          const succeeded = payload as ToolSucceededData;
          view.outcome = "succeeded";
          view.ok = true;
          view.durationMs = succeeded.durationMs;
        } else if (event.type === "tool.failed") {
          const failed = payload as ToolFailedData;
          view.outcome = "failed";
          view.ok = false;
          view.error = `${failed.code}: ${failed.message}`;
          pushError(state, event, "tool.failed", failed.code, failed.message);
        } else {
          const denied = payload as ToolDeniedData;
          view.outcome = "denied";
          view.ok = false;
          view.error = denied.reason;
        }
        break;
      }
      case "permission.requested": {
        const payload = payloadOf<PermissionRequestedData>(event);
        if (!payload) break;
        const view: PermissionView = {
          seq: event.seq,
          at: event.at,
          kind: "prompt",
          tool: payload.tool,
          riskLevel: payload.riskLevel,
          questionId: payload.questionId,
        };
        state.permissions.push(view);
        state.openPermissions.set(payload.questionId, view);
        break;
      }
      case "permission.responded": {
        const payload = payloadOf<PermissionRespondedData>(event);
        if (!payload) break;
        const open = state.openPermissions.get(payload.questionId);
        if (open) {
          open.choice = payload.choice;
          state.openPermissions.delete(payload.questionId);
        } else {
          state.permissions.push({
            seq: event.seq,
            at: event.at,
            kind: "prompt",
            tool: "(unknown)",
            questionId: payload.questionId,
            choice: payload.choice,
          });
        }
        break;
      }
      case "permission.auto": {
        const payload = payloadOf<PermissionAutoData>(event);
        if (!payload) break;
        state.permissions.push({
          seq: event.seq,
          at: event.at,
          kind: "auto",
          tool: payload.tool,
          choice: payload.mode,
          reason: payload.reason,
        });
        break;
      }
      case "permission.denied": {
        const payload = payloadOf<PermissionDeniedData>(event);
        if (!payload) break;
        state.permissions.push({
          seq: event.seq,
          at: event.at,
          kind: "denied",
          tool: payload.tool,
          reason: payload.reason,
        });
        break;
      }
      case "step.checks_evaluated": {
        const payload = payloadOf<StepChecksEvaluatedData>(event);
        if (!payload) break;
        for (const result of payload.results) {
          const view: CheckView = {
            seq: event.seq,
            at: event.at,
            stepId: payload.stepId,
            checkId: result.checkId,
            kind: result.kind,
            passed: result.passed,
            strict: result.strict,
          };
          if (result.detail !== undefined) view.detail = result.detail;
          state.checks.push(view);
        }
        break;
      }
      case "error.raised": {
        const payload = payloadOf<ErrorRaisedData>(event);
        if (!payload) break;
        pushError(state, event, "error.raised", payload.code, payload.message);
        break;
      }
      default:
        break;
    }
  }

  return {
    header: state.header,
    phases: state.phases,
    modelCalls: state.modelCalls,
    toolCalls: state.toolCalls,
    permissions: state.permissions,
    checks: state.checks,
    errors: state.errors,
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Correlation key for a tool call: tool + optional step binding. */
function toolKey(tool: string, stepId: string | undefined): string {
  return `${tool}@${stepId ?? ""}`;
}

/** Find the open tool row an outcome belongs to (LIFO, tool+step match). */
function findOpenTool(state: FoldState, tool: string, stepId: string | undefined): number {
  const exact = toolKey(tool, stepId);
  for (let i = state.openTools.length - 1; i >= 0; i--) {
    if (state.openTools[i]!.key === exact) return i;
  }
  for (let i = state.openTools.length - 1; i >= 0; i--) {
    if (state.openTools[i]!.view.tool === tool) return i;
  }
  return -1;
}

/** Round USD to 6 decimals. */
function roundUsd(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}
