/**
 * The run tracer (Spec §4.3 C3 — OpenTelemetry-style spans per run).
 *
 * `ingest` is the single entry point: the runtime forwards ledger appends
 * (live via `subscribe`, or replayed records) and the tracer dispatches each
 * event to the pure span builders in `spans.ts`, maintaining a span TREE:
 * model calls and tool calls parent to the currently-open step span, steps
 * parent to the run root. `snapshot` renders the nested timing tree the
 * Trace Console shows; `timeline` renders the event strip.
 *
 * Determinism (CONVENTIONS §4): span ids derive from event seqs, tree order
 * from (startedAt, spanId) — the same event log always produces the same
 * snapshot.
 */

import { eventMeta } from "../events/schema";
import {
  applyModelCallCompletion,
  applyModelCallFailure,
  applyRunTerminal,
  applyStepOutcome,
  applyToolOutcome,
  RUN_ROOT_SPAN_NAME,
  spanFromContextAssembled,
  spanFromContextCompacted,
  spanFromModelCallCompleted,
  spanFromModelCallFailed,
  spanFromModelCallStarted,
  spanFromPermissionEvent,
  spanFromPermissionResponse,
  spanFromPlanProposed,
  spanFromRunStarted,
  spanFromStepEvent,
  spanFromToolLifecycle,
} from "./spans";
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
  RunSpanSnapshot,
  RunStartedData,
  Span,
  SpanNode,
  StepChecksEvaluatedData,
  StepDispatchedData,
  StepObservationData,
  StepOutcomeData,
  StepToolInvokedData,
  TimelineEntry,
  ToolEventData,
  ToolInvokedData,
  TraceEventLike,
} from "./types";
import { payloadOf } from "./types";

/** Bucket for events that arrive without a runId (defensive). */
const UNKNOWN_RUN = "_unknown";

/** Per-run mutable trace state (all keyed lookup tables for O(1) wiring). */
interface RunTraceState {
  spans: Map<string, Span>;
  events: TraceEventLike[];
  rootSpanId?: string;
  /** Currently-open step span — model/tool calls parent to it. */
  currentStepSpanId?: string;
  stepSpans: Map<string, string>;
  modelCalls: Map<string, string>;
  toolStack: Array<{ tool: string; stepId?: string; spanId: string }>;
  permissions: Map<string, string>;
}

/** Options for the manual span API. */
export interface ManualSpanSpec {
  name: string;
  parentId?: string;
  attributes?: Span["attributes"];
  /** Start timestamp; defaults to the injected clock. */
  at?: string;
}

/** Patches applicable when ending a span. */
export interface EndSpanPatch {
  status?: Span["status"];
  attributes?: Span["attributes"];
  at?: string;
}

/**
 * Builds and stores spans for many runs. Not a port — a pure in-memory
 * projection of the events it has ingested.
 */
export class Tracer {
  private readonly clock: { nowIso(): string };
  private readonly runs = new Map<string, RunTraceState>();
  /** spanId → runId index for the manual endSpan API. */
  private readonly spanRun = new Map<string, string>();
  private manualCounter = 0;

  /**
   * @param clock - injectable time source for manual spans (event-derived
   *   timestamps always come from the events themselves).
   */
  constructor(clock: { nowIso(): string }) {
    this.clock = clock;
  }

  /**
   * Ingest one event — the single entry point. Unknown event types are
   * recorded for the timeline but produce no spans.
   *
   * @param event - a ledger append (or replayed record), structurally typed.
   */
  ingest(event: TraceEventLike): void {
    const runId = event.runId ?? UNKNOWN_RUN;
    const state = this.ensureState(runId);
    state.events.push(event);
    this.dispatch(event, runId, state);
  }

  /**
   * Open a span manually (runtime-instrumented regions the ledger does not
   * model). Ids are `span_manual_<n>`, allocated in call order.
   *
   * @param runId - the run the span belongs to.
   * @param spec - name, optional parent, attributes and start time.
   * @returns the opened span (status unset).
   */
  startSpan(runId: string, spec: ManualSpanSpec): Span {
    const state = this.ensureState(runId);
    this.manualCounter += 1;
    const span: Span = {
      spanId: `span_manual_${this.manualCounter}`,
      name: spec.name,
      startedAt: spec.at ?? this.clockNow(),
      attributes: { ...(spec.attributes ?? {}) },
      status: "unset",
      events: [{ name: "started", at: spec.at ?? this.clockNow() }],
    };
    if (spec.parentId !== undefined) span.parentId = spec.parentId;
    state.spans.set(span.spanId, span);
    this.spanRun.set(span.spanId, runId);
    return span;
  }

  /**
   * Close a span opened via {@link startSpan} (or left open by an
   * interrupted stream).
   *
   * @param spanId - the span to close.
   * @param patch - optional status/attribute/time updates.
   * @returns the closed span, or null when the id is unknown.
   */
  endSpan(spanId: string, patch: EndSpanPatch = {}): Span | null {
    const runId = this.spanRun.get(spanId);
    if (runId === undefined) return null;
    const state = this.runs.get(runId);
    const span = state?.spans.get(spanId);
    if (!state || !span) return null;
    const at = patch.at ?? this.clockNow();
    const ended = Date.parse(at);
    const started = Date.parse(span.startedAt);
    const next: Span = {
      ...span,
      endedAt: at,
      status: patch.status ?? span.status,
      attributes: { ...span.attributes, ...(patch.attributes ?? {}) },
      events: [...span.events, { name: "ended", at }],
    };
    if (Number.isFinite(started) && Number.isFinite(ended) && ended >= started) {
      next.durationMs = ended - started;
    }
    state.spans.set(spanId, next);
    return next;
  }

  /**
   * Snapshot one run: flat span list plus the nested timing tree.
   *
   * @param runId - the run to snapshot.
   * @returns spans sorted by (startedAt, spanId); roots are spans whose
   *   parent is absent from the set (or undefined), children sorted the same
   *   way. Unknown runs return an empty snapshot.
   */
  snapshot(runId: string): RunSpanSnapshot {
    const state = this.runs.get(runId);
    if (!state) return { runId, spans: [], tree: [] };
    const spans = [...state.spans.values()].sort(compareSpans);
    const nodes = new Map<string, SpanNode>();
    for (const span of spans) nodes.set(span.spanId, { span, children: [] });
    const roots: SpanNode[] = [];
    for (const span of spans) {
      const node = nodes.get(span.spanId)!;
      const parent = span.parentId !== undefined ? nodes.get(span.parentId) : undefined;
      if (parent) parent.children.push(node);
      else roots.push(node);
    }
    return { runId, spans, tree: roots };
  }

  /**
   * Timeline rows for one run: every ingested event with its display
   * metadata (severity + category from the event catalog).
   *
   * @param runId - the run to render.
   * @returns entries sorted by seq; empty for unknown runs.
   */
  timeline(runId: string): TimelineEntry[] {
    const state = this.runs.get(runId);
    if (!state) return [];
    return [...state.events]
      .sort((a, b) => a.seq - b.seq)
      .map((event) => {
        const meta = eventMeta(event.type);
        return {
          at: event.at,
          seq: event.seq,
          type: event.type,
          severity: meta.severity,
          category: meta.category,
        };
      });
  }

  /** Look up a single span. */
  span(runId: string, spanId: string): Span | undefined {
    return this.runs.get(runId)?.spans.get(spanId);
  }

  /** Number of spans stored for a run. */
  spanCount(runId: string): number {
    return this.runs.get(runId)?.spans.size ?? 0;
  }

  /** All run ids seen so far (insertion order). */
  runIds(): string[] {
    return [...this.runs.keys()];
  }

  /**
   * Drop one run's trace state, or everything when `runId` is omitted.
   *
   * @param runId - optional run to forget.
   */
  forget(runId?: string): void {
    if (runId === undefined) {
      this.runs.clear();
      this.spanRun.clear();
      return;
    }
    const state = this.runs.get(runId);
    if (state) {
      for (const spanId of state.spans.keys()) this.spanRun.delete(spanId);
    }
    this.runs.delete(runId);
  }

  // -- dispatch ----------------------------------------------------------------

  /** Route one event to its span builder(s). */
  private dispatch(event: TraceEventLike, runId: string, state: RunTraceState): void {
    const ctxBase = { seq: event.seq, at: event.at, runId };

    switch (event.type) {
      case "run.started": {
        const payload = payloadOf<RunStartedData>(event);
        if (!payload) return;
        const span = spanFromRunStarted(payload, { ...ctxBase });
        state.spans.set(span.spanId, span);
        this.spanRun.set(span.spanId, runId);
        state.rootSpanId = span.spanId;
        return;
      }
      case "plan.proposed": {
        const payload = payloadOf<PlanProposedData>(event);
        if (!payload) return;
        this.addSelfClosing(state, runId, spanFromPlanProposed(payload, { ...ctxBase, parentId: state.rootSpanId }));
        return;
      }
      case "step.dispatched": {
        const payload = payloadOf<StepDispatchedData>(event);
        if (!payload) return;
        // A re-dispatch (retry) supersedes any still-open span for the step.
        const prior = state.stepSpans.get(payload.stepId);
        if (prior) this.forceClose(state, prior, event.at, "error", "superseded");
        const span = spanFromStepEvent("dispatched", payload, {
          ...ctxBase,
          parentId: state.rootSpanId,
        });
        state.spans.set(span.spanId, span);
        this.spanRun.set(span.spanId, runId);
        state.stepSpans.set(payload.stepId, span.spanId);
        state.currentStepSpanId = span.spanId;
        return;
      }
      case "step.tool_invoked": {
        const payload = payloadOf<StepToolInvokedData>(event);
        if (!payload) return;
        this.addSelfClosing(
          state,
          runId,
          spanFromStepEvent("tool_invoked", payload, {
            ...ctxBase,
            parentId: state.stepSpans.get(payload.stepId) ?? state.rootSpanId,
          }),
        );
        return;
      }
      case "step.observation": {
        const payload = payloadOf<StepObservationData>(event);
        if (!payload) return;
        this.addSelfClosing(
          state,
          runId,
          spanFromStepEvent("observation", payload, {
            ...ctxBase,
            parentId: state.stepSpans.get(payload.stepId) ?? state.rootSpanId,
          }),
        );
        return;
      }
      case "step.checks_evaluated": {
        const payload = payloadOf<StepChecksEvaluatedData>(event);
        if (!payload) return;
        this.addSelfClosing(
          state,
          runId,
          spanFromStepEvent("checks", payload, {
            ...ctxBase,
            parentId: state.stepSpans.get(payload.stepId) ?? state.rootSpanId,
          }),
        );
        return;
      }
      case "step.outcome": {
        const payload = payloadOf<StepOutcomeData>(event);
        if (!payload) return;
        const openId = state.stepSpans.get(payload.stepId);
        if (openId) {
          const open = state.spans.get(openId);
          if (open) state.spans.set(openId, applyStepOutcome(open, payload, event.at));
          state.stepSpans.delete(payload.stepId);
        }
        if (state.currentStepSpanId === openId) state.currentStepSpanId = undefined;
        return;
      }
      case "model.call_started": {
        const payload = payloadOf<ModelCallStartedData>(event);
        if (!payload) return;
        const span = spanFromModelCallStarted(payload, {
          ...ctxBase,
          parentId: state.currentStepSpanId ?? state.rootSpanId,
        });
        state.spans.set(span.spanId, span);
        this.spanRun.set(span.spanId, runId);
        state.modelCalls.set(payload.callId, span.spanId);
        return;
      }
      case "model.call_completed": {
        const payload = payloadOf<ModelCallCompletedData>(event);
        if (!payload) return;
        const openId = state.modelCalls.get(payload.callId);
        const open = openId !== undefined ? state.spans.get(openId) : undefined;
        if (open && openId !== undefined) {
          state.spans.set(openId, applyModelCallCompletion(open, payload, event.at));
          state.modelCalls.delete(payload.callId);
        } else {
          // Late attach (no start event seen): stand-alone completed span.
          this.addSelfClosing(
            state,
            runId,
            spanFromModelCallCompleted(payload, {
              ...ctxBase,
              parentId: state.currentStepSpanId ?? state.rootSpanId,
            }),
          );
        }
        return;
      }
      case "model.call_failed": {
        const payload = payloadOf<ModelCallFailedData>(event);
        if (!payload) return;
        const openId = state.modelCalls.get(payload.callId);
        const open = openId !== undefined ? state.spans.get(openId) : undefined;
        if (open && openId !== undefined) {
          state.spans.set(openId, applyModelCallFailure(open, payload, event.at));
          state.modelCalls.delete(payload.callId);
        } else {
          this.addSelfClosing(
            state,
            runId,
            spanFromModelCallFailed(payload, {
              ...ctxBase,
              parentId: state.currentStepSpanId ?? state.rootSpanId,
            }),
          );
        }
        return;
      }
      case "tool.invoked": {
        const payload = payloadOf<ToolInvokedData>(event);
        if (!payload) return;
        const span = spanFromToolLifecycle("invoked", payload, {
          ...ctxBase,
          parentId: state.currentStepSpanId ?? state.rootSpanId,
        });
        state.spans.set(span.spanId, span);
        this.spanRun.set(span.spanId, runId);
        state.toolStack.push({ tool: payload.tool, stepId: payload.stepId, spanId: span.spanId });
        return;
      }
      case "tool.succeeded":
      case "tool.failed":
      case "tool.denied": {
        const payload = payloadOf<ToolEventData>(event);
        if (!payload) return;
        const kind = event.type === "tool.succeeded" ? "succeeded" : event.type === "tool.failed" ? "failed" : "denied";
        const matchIdx = this.findToolStackMatch(state, payload.tool, payload.stepId);
        if (matchIdx >= 0) {
          const entry = state.toolStack[matchIdx]!;
          state.toolStack.splice(matchIdx, 1);
          const open = state.spans.get(entry.spanId);
          if (open) {
            state.spans.set(
              entry.spanId,
              applyToolOutcome(open, kind, payload, event.at),
            );
          }
        } else {
          this.addSelfClosing(
            state,
            runId,
            spanFromToolLifecycle(kind, payload, {
              ...ctxBase,
              parentId: state.currentStepSpanId ?? state.rootSpanId,
            }),
          );
        }
        return;
      }
      case "context.assembled": {
        const payload = payloadOf<ContextAssembledData>(event);
        if (!payload) return;
        this.addSelfClosing(state, runId, spanFromContextAssembled(payload, { ...ctxBase, parentId: state.rootSpanId }));
        return;
      }
      case "context.compacted": {
        const payload = payloadOf<ContextCompactedData>(event);
        if (!payload) return;
        this.addSelfClosing(state, runId, spanFromContextCompacted(payload, { ...ctxBase, parentId: state.rootSpanId }));
        return;
      }
      case "permission.requested": {
        const payload = payloadOf<PermissionRequestedData>(event);
        if (!payload) return;
        const span = spanFromPermissionEvent("requested", payload, {
          ...ctxBase,
          parentId: state.currentStepSpanId ?? state.rootSpanId,
        });
        state.spans.set(span.spanId, span);
        this.spanRun.set(span.spanId, runId);
        state.permissions.set(payload.questionId, span.spanId);
        return;
      }
      case "permission.responded": {
        const payload = payloadOf<PermissionRespondedData>(event);
        if (!payload) return;
        const openId = state.permissions.get(payload.questionId);
        if (openId !== undefined && state.spans.has(openId)) {
          const status: Span["status"] = payload.choice === "deny" ? "error" : "ok";
          this.forceClose(state, openId, event.at, status, `responded:${payload.choice}`);
          state.permissions.delete(payload.questionId);
        } else {
          this.addSelfClosing(
            state,
            runId,
            spanFromPermissionResponse(payload, payload.questionId, {
              ...ctxBase,
              parentId: state.currentStepSpanId ?? state.rootSpanId,
            }),
          );
        }
        return;
      }
      case "permission.auto": {
        const payload = payloadOf<PermissionAutoData>(event);
        if (!payload) return;
        this.addSelfClosing(
          state,
          runId,
          spanFromPermissionEvent("auto", payload, { ...ctxBase, parentId: state.currentStepSpanId ?? state.rootSpanId }),
        );
        return;
      }
      case "permission.denied": {
        const payload = payloadOf<PermissionDeniedData>(event);
        if (!payload) return;
        this.addSelfClosing(
          state,
          runId,
          spanFromPermissionEvent("denied", payload, { ...ctxBase, parentId: state.currentStepSpanId ?? state.rootSpanId }),
        );
        return;
      }
      case "run.completed":
      case "run.failed":
      case "run.interrupted": {
        const kind = event.type === "run.completed" ? "completed" : event.type === "run.failed" ? "failed" : "interrupted";
        this.closeRun(state, runId, kind, event.at);
        return;
      }
      default:
        // Recorded for the timeline; no span semantics.
        return;
    }
  }

  // -- internals ----------------------------------------------------------------

  /** Get (or create) the state for a run. */
  private ensureState(runId: string): RunTraceState {
    let state = this.runs.get(runId);
    if (!state) {
      state = {
        spans: new Map(),
        events: [],
        stepSpans: new Map(),
        modelCalls: new Map(),
        toolStack: [],
        permissions: new Map(),
      };
      this.runs.set(runId, state);
    }
    return state;
  }

  /** Store a self-closing span (already complete from its builder). */
  private addSelfClosing(state: RunTraceState, runId: string, span: Span): void {
    state.spans.set(span.spanId, span);
    this.spanRun.set(span.spanId, runId);
  }

  /** Find the stack entry an outcome belongs to: tool + stepId match, LIFO. */
  private findToolStackMatch(
    state: RunTraceState,
    tool: string,
    stepId: string | undefined,
  ): number {
    for (let i = state.toolStack.length - 1; i >= 0; i--) {
      const entry = state.toolStack[i]!;
      if (entry.tool === tool && entry.stepId === stepId) return i;
    }
    // Fallback: most recent open call of the same tool regardless of step.
    for (let i = state.toolStack.length - 1; i >= 0; i--) {
      const entry = state.toolStack[i]!;
      if (entry.tool === tool) return i;
    }
    return -1;
  }

  /** Force-close an open span with an explicit status + marker event. */
  private forceClose(
    state: RunTraceState,
    spanId: string,
    at: string,
    status: Span["status"],
    marker: string,
  ): void {
    const span = state.spans.get(spanId);
    if (!span) return;
    const started = Date.parse(span.startedAt);
    const ended = Date.parse(at);
    const next: Span = {
      ...span,
      endedAt: at,
      status,
      events: [...span.events, { name: marker, at }],
    };
    if (Number.isFinite(started) && Number.isFinite(ended) && ended >= started) {
      next.durationMs = ended - started;
    }
    state.spans.set(spanId, next);
  }

  /** Close the run root and every still-open span on a terminal event. */
  private closeRun(
    state: RunTraceState,
    runId: string,
    kind: "completed" | "failed" | "interrupted",
    at: string,
  ): void {
    const forcedStatus: Span["status"] = kind === "completed" ? "ok" : "error";
    for (const spanId of state.modelCalls.values()) {
      this.forceClose(state, spanId, at, forcedStatus, `run_${kind}`);
    }
    state.modelCalls.clear();
    for (const spanId of state.stepSpans.values()) {
      this.forceClose(state, spanId, at, forcedStatus, `run_${kind}`);
    }
    state.stepSpans.clear();
    for (const entry of state.toolStack) {
      this.forceClose(state, entry.spanId, at, forcedStatus, `run_${kind}`);
    }
    state.toolStack = [];
    for (const spanId of state.permissions.values()) {
      this.forceClose(state, spanId, at, forcedStatus, `run_${kind}`);
    }
    state.permissions.clear();
    state.currentStepSpanId = undefined;

    if (state.rootSpanId) {
      const root = state.spans.get(state.rootSpanId);
      if (root) {
        state.spans.set(state.rootSpanId, applyRunTerminal(root, kind, at));
      }
    } else {
      // No run.started ever seen: synthesize the root so the tree has one.
      const span = spanFromRunStarted({ goal: "", config: {}, workspaceRoot: "", principal: "" }, {
        seq: 0,
        at,
        runId,
      });
      const named: Span = { ...span, name: RUN_ROOT_SPAN_NAME };
      state.spans.set(named.spanId, applyRunTerminal(named, kind, at));
      state.rootSpanId = named.spanId;
      this.spanRun.set(named.spanId, runId);
    }
  }

  /** Current ISO time from the injected clock (manual spans). */
  private clockNow(): string {
    return this.clock.nowIso();
  }
}

/** Span sort: startedAt, then spanId — total, deterministic order. */
function compareSpans(a: Span, b: Span): number {
  if (a.startedAt < b.startedAt) return -1;
  if (a.startedAt > b.startedAt) return 1;
  return a.spanId < b.spanId ? -1 : a.spanId > b.spanId ? 1 : 0;
}
