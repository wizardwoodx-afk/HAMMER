/**
 * Observability contracts (Spec §4.3 C3 — observability and evaluation).
 *
 * Spans follow the OpenTelemetry GenAI semantic conventions (the attribute
 * vocabulary lives in `spans.ts`); timelines and projections fold the run's
 * event stream into the shapes the Trace Console, cost dashboard and replay
 * scrubber render. Events flow IN through a structural `TraceEventLike`
 * (no ledger import — observability stays decoupled from event sourcing
 * internals) and observations flow OUT through the `eventAppended` tap.
 */

import { z } from "zod";
import type { HostTime } from "../host/types";
import {
  ContextAssembledPayload,
  ContextCompactedPayload,
  EconomicsCacheRatioPayload,
  ErrorRaisedPayload,
  InjectionSuspectedPayload,
  ModelCallCompletedPayload,
  ModelCallFailedPayload,
  ModelCallStartedPayload,
  PermissionAutoPayload,
  PermissionDeniedPayload,
  PermissionRequestedPayload,
  PermissionRespondedPayload,
  PlanProposedPayload,
  RunCompletedPayload,
  RunFailedPayload,
  RunStartedPayload,
  RunStatusChangedPayload,
  StepChecksEvaluatedPayload,
  StepDispatchedPayload,
  StepObservationPayload,
  StepOutcomePayload,
  StepToolInvokedPayload,
  ToolDeniedPayload,
  ToolFailedPayload,
  ToolInvokedPayload,
  ToolSucceededPayload,
} from "../events/schema";

// ---------------------------------------------------------------------------
// Structural event shape (what the tracer/metrics/traceView consume)
// ---------------------------------------------------------------------------

/**
 * The minimal event structure observability consumes. The runtime forwards
 * ledger appends here (or replays stored records); payloads are the
 * catalog-validated shapes below. `runId` is optional because the ledger
 * usually carries it on the envelope — callers may omit it per-batch.
 */
export interface TraceEventLike {
  type: string;
  seq: number;
  at: string;
  runId?: string;
  payload: unknown;
}

/** The outbound tap: one call per ingested event, post-processing. */
export interface ObservedEvent {
  type: string;
  seq: number;
  at: string;
  payload: unknown;
}

// ---------------------------------------------------------------------------
// Payload types derived from the event catalog (single source of truth)
// ---------------------------------------------------------------------------

export type RunStartedData = z.infer<typeof RunStartedPayload>;
export type RunStatusChangedData = z.infer<typeof RunStatusChangedPayload>;
export type RunCompletedData = z.infer<typeof RunCompletedPayload>;
export type RunFailedData = z.infer<typeof RunFailedPayload>;
export type PlanProposedData = z.infer<typeof PlanProposedPayload>;
export type StepDispatchedData = z.infer<typeof StepDispatchedPayload>;
export type StepToolInvokedData = z.infer<typeof StepToolInvokedPayload>;
export type StepObservationData = z.infer<typeof StepObservationPayload>;
export type StepChecksEvaluatedData = z.infer<typeof StepChecksEvaluatedPayload>;
export type StepOutcomeData = z.infer<typeof StepOutcomePayload>;
export type ModelCallStartedData = z.infer<typeof ModelCallStartedPayload>;
export type ModelCallCompletedData = z.infer<typeof ModelCallCompletedPayload>;
export type ModelCallFailedData = z.infer<typeof ModelCallFailedPayload>;
export type ToolInvokedData = z.infer<typeof ToolInvokedPayload>;
export type ToolSucceededData = z.infer<typeof ToolSucceededPayload>;
export type ToolFailedData = z.infer<typeof ToolFailedPayload>;
export type ToolDeniedData = z.infer<typeof ToolDeniedPayload>;

/** Union of every tool-lifecycle payload (invocation + three outcomes). */
export type ToolEventData = ToolInvokedData | ToolSucceededData | ToolFailedData | ToolDeniedData;

/** Union of every step payload the span mappers and projections consume. */
export type StepEventData =
  | StepDispatchedData
  | StepToolInvokedData
  | StepObservationData
  | StepChecksEvaluatedData
  | StepOutcomeData;

export type ContextAssembledData = z.infer<typeof ContextAssembledPayload>;
export type ContextCompactedData = z.infer<typeof ContextCompactedPayload>;
export type PermissionRequestedData = z.infer<typeof PermissionRequestedPayload>;
export type PermissionRespondedData = z.infer<typeof PermissionRespondedPayload>;
export type PermissionAutoData = z.infer<typeof PermissionAutoPayload>;
export type PermissionDeniedData = z.infer<typeof PermissionDeniedPayload>;
export type ErrorRaisedData = z.infer<typeof ErrorRaisedPayload>;
export type InjectionSuspectedData = z.infer<typeof InjectionSuspectedPayload>;
export type EconomicsCacheRatioData = z.infer<typeof EconomicsCacheRatioPayload>;

// ---------------------------------------------------------------------------
// Spans
// ---------------------------------------------------------------------------

/** A single timestamped annotation on a span. */
export interface SpanEvent {
  name: string;
  at: string;
}

/**
 * One span. Attribute names follow the GenAI semantic conventions plus
 * Work customs (`cowork.*`) — see `spans.ts` for the vocabulary.
 */
export interface Span {
  spanId: string;
  parentId?: string;
  name: string;
  startedAt: string;
  endedAt?: string;
  durationMs?: number;
  attributes: Record<string, string | number | boolean>;
  status: "ok" | "error" | "unset";
  events: SpanEvent[];
}

/** A span plus its nested children (the trace tree the UI renders). */
export interface SpanNode {
  span: Span;
  children: SpanNode[];
}

/** Per-run span snapshot: flat list + nested roots. */
export interface RunSpanSnapshot {
  runId: string;
  spans: Span[];
  tree: SpanNode[];
}

/** One timeline row (event × display metadata). */
export interface TimelineEntry {
  at: string;
  seq: number;
  type: string;
  severity: "info" | "warn" | "error";
  category: string;
}

/** Context the span mappers need to stamp ids, parents and clocks. */
export interface SpanContext {
  /** Ledger seq of the source event — part of the deterministic span id. */
  seq: number;
  /** ISO timestamp of the source event. */
  at: string;
  runId?: string;
  parentId?: string;
  /** Disambiguator when one event yields several spans (default 1). */
  n?: number;
  /** Request max tokens, when known (ledger events do not carry it). */
  maxTokens?: number;
}

// ---------------------------------------------------------------------------
// Dependencies
// ---------------------------------------------------------------------------

/**
 * Outbound observability events. `eventAppended` fires once per ingested
 * event AFTER spans and metrics are updated — the runtime bridges it to the
 * live UI stream (the same payloads the ledger already validated).
 */
export interface ObserveEvents {
  eventAppended?(event: ObservedEvent): void;
}

/** Injected dependencies for the observability module. */
export interface ObserveDeps {
  clock: HostTime;
  events?: ObserveEvents;
}

// ---------------------------------------------------------------------------
// Payload narrowing helper
// ---------------------------------------------------------------------------

/**
 * Narrow an event payload to a catalog type. This is the documented parse
 * boundary between the untyped envelope and the typed catalog: payloads were
 * validated against the event catalog's zod schema at append time
 * (`events/ledger.ts`), so the cast is safe for well-formed ledgers; the
 * `isRecord` guard keeps malformed replays from crashing the console.
 *
 * @param event - the ingested event.
 * @returns the payload typed as `T`, or null when it is not an object.
 */
export function payloadOf<T>(event: TraceEventLike): T | null {
  if (event.payload === null || typeof event.payload !== "object") return null;
  // SAFETY: ledger-validated catalog payload; see function doc.
  return event.payload as T;
}

/** True when a value is a non-null, non-array object. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
