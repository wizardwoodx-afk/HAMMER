/**
 * Composition factory for the observability module (Spec §4.3 C3).
 *
 * Wires the tracer, metrics registry and dashboard service over the injected
 * clock, and exposes `attach` — the single integration point: the runtime
 * passes a `subscribe(cb)` function (typically `ledger.subscribe`) and every
 * appended event flows to spans, metrics and the outbound `eventAppended`
 * tap (which the service shell bridges to the live UI stream).
 */

import { DashboardService } from "./costDashboard";
import { MetricsRegistry } from "./metrics";
import { Tracer } from "./tracer";
import { projectRun } from "./traceView";
import type { ObserveDeps, TraceEventLike } from "./types";
import type { RunProjection } from "./traceView";

/** A ledger-ish subscription: register a listener, get an unsubscribe. */
export type SubscribeFn = (listener: (event: TraceEventLike) => void) => () => void;

/** The public surface of the observability module. */
export interface Observability {
  /** Span tree builder (`ingest`, `snapshot`, `timeline`, manual spans). */
  readonly tracer: Tracer;
  /** Counters / gauges / histograms (`ingest`, `track*`, `snapshot`). */
  readonly metrics: MetricsRegistry;
  /** Cost breakdowns, workspace series, economics scores. */
  readonly dashboards: DashboardService;

  /**
   * Attach to a ledger-ish stream. Every forwarded event is ingested by the
   * tracer AND the metrics registry, then re-broadcast through the
   * `eventAppended` tap. Safe to call once per ledger; the returned stop
   * function detaches.
   */
  attach(subscribe: SubscribeFn): () => void;

  /** Ingest a single event directly (replay loops, batch imports). */
  ingest(event: TraceEventLike): void;

  /** Pure TraceView projection (also used by the replay scrubber). */
  projectRun(events: readonly TraceEventLike[]): RunProjection;

  /** Reset the tracer and metrics for one run, or everything. */
  reset(runId?: string): void;
}

/**
 * Assemble the observability module.
 *
 * @param deps - the injected clock plus the optional outbound event tap.
 * @returns the module facade.
 * @example
 * ```ts
 * const observe = createObservability({ clock: host.time });
 * const detach = observe.attach((cb) => ledger.subscribe(cb));
 * const tree = observe.tracer.snapshot(runId);
 * ```
 */
export function createObservability(deps: ObserveDeps): Observability {
  const tracer = new Tracer(deps.clock);
  const metrics = new MetricsRegistry();
  const dashboards = new DashboardService();

  const ingest = (event: TraceEventLike): void => {
    tracer.ingest(event);
    metrics.ingest(event);
    deps.events?.eventAppended?.({
      type: event.type,
      seq: event.seq,
      at: event.at,
      payload: event.payload,
    });
  };

  return {
    tracer,
    metrics,
    dashboards,

    attach(subscribe: SubscribeFn): () => void {
      return subscribe(ingest);
    },

    ingest,

    projectRun(events: readonly TraceEventLike[]): RunProjection {
      return projectRun(events);
    },

    reset(runId?: string): void {
      tracer.forget(runId);
      metrics.reset(runId);
    },
  };
}
