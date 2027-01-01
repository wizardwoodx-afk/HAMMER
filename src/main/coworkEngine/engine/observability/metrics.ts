/**
 * The metrics registry (Spec §4.3 C3 — the numbers behind the cost
 * dashboard and the Economics Governor's SLOs).
 *
 * Three instrument families over labeled series:
 * - **counters** — monotonically increasing totals (model calls, tokens,
 *   tool calls by name, permission prompts allowed/denied, injection flags,
 *   steps by status);
 * - **gauges** — point-in-time values (cache hit ratio);
 * - **histograms** — distributions with real nearest-rank p50/p90/p99
 *   computed from the sorted samples (call durations, cost per call).
 *
 * Determinism: series keys are canonicalized (name + sorted labels), and
 * `snapshot()` emits arrays sorted by (name, labels) — the same metric
 * history always serializes identically (CONVENTIONS §4).
 */

import type { TraceEventLike } from "./types";
import { payloadOf } from "./types";
import type {
  EconomicsCacheRatioData,
  InjectionSuspectedData,
  ModelCallCompletedData,
  PermissionAutoData,
  PermissionDeniedData,
  PermissionRespondedData,
  StepOutcomeData,
  ToolEventData,
  ToolSucceededData,
} from "./types";

// ---------------------------------------------------------------------------
// Metric shapes
// ---------------------------------------------------------------------------

/** Canonical label set attached to a series. */
export type MetricLabels = Readonly<Record<string, string>>;

/** One labeled series value as it appears in a snapshot. */
export interface MetricSeries {
  name: string;
  labels: MetricLabels;
  value: number;
}

/** Histogram statistics computed from stored samples. */
export interface HistogramStats {
  count: number;
  sum: number;
  min: number;
  max: number;
  mean: number;
  p50: number;
  p90: number;
  p99: number;
}

/** One labeled histogram series as it appears in a snapshot. */
export interface HistogramSeries {
  name: string;
  labels: MetricLabels;
  stats: HistogramStats;
}

/** Deterministic JSON snapshot for the cost dashboard. */
export interface MetricsSnapshot {
  counters: MetricSeries[];
  gauges: MetricSeries[];
  histograms: HistogramSeries[];
}

/** Usage/cost facts for one model call (from an event or a budget entry). */
export interface ModelCallFacts {
  runId?: string;
  task?: string;
  modelClass?: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  costUsd: number;
  durationMs?: number;
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

/**
 * In-process metrics registry. Events arrive via {@link MetricsRegistry.ingest}
 * (dispatched by type) or through the explicit `track*` methods for
 * non-event-driven sources (budget replays, service-shell probes).
 */
export class MetricsRegistry {
  private readonly counters = new Map<string, { name: string; labels: MetricLabels; value: number }>();
  private readonly gauges = new Map<string, { name: string; labels: MetricLabels; value: number }>();
  private readonly histograms = new Map<string, { name: string; labels: MetricLabels; samples: number[] }>();

  /**
   * Ingest one event and update every metric it carries. Unknown event types
   * are ignored — the registry is a projection, never a validator.
   *
   * @param event - a ledger append (or replayed record).
   */
  ingest(event: TraceEventLike): void {
    switch (event.type) {
      case "model.call_completed": {
        const payload = payloadOf<ModelCallCompletedData>(event);
        if (payload) {
          this.trackModelCall({
            runId: event.runId,
            model: payload.model,
            inputTokens: payload.inputTokens,
            outputTokens: payload.outputTokens,
            cachedInputTokens: payload.cachedInputTokens,
            costUsd: payload.costUsd,
            durationMs: payload.durationMs,
          });
        }
        return;
      }
      case "tool.succeeded":
      case "tool.failed":
      case "tool.denied": {
        const payload = payloadOf<ToolEventData>(event);
        if (!payload) return;
        const outcome = event.type === "tool.succeeded" ? "succeeded" : event.type === "tool.failed" ? "failed" : "denied";
        this.trackToolCall(payload.tool, event.runId, outcome);
        if (event.type === "tool.succeeded") {
          const durationMs = (payload as ToolSucceededData).durationMs;
          if (Number.isFinite(durationMs) && durationMs >= 0) {
            this.observe("tool.call_duration_ms", { tool: payload.tool }, durationMs);
          }
        }
        return;
      }
      case "permission.responded": {
        const payload = payloadOf<PermissionRespondedData>(event);
        if (payload) {
          this.trackPermission(event.runId, payload.choice === "deny" ? "denied" : "allowed");
        }
        return;
      }
      case "permission.auto": {
        const payload = payloadOf<PermissionAutoData>(event);
        if (payload) this.trackPermission(event.runId, "allowed");
        return;
      }
      case "permission.denied": {
        const payload = payloadOf<PermissionDeniedData>(event);
        if (payload) this.trackPermission(event.runId, "denied");
        return;
      }
      case "injection.suspected": {
        if (payloadOf<InjectionSuspectedData>(event)) {
          this.trackInjectionFlag(event.runId);
        }
        return;
      }
      case "step.outcome": {
        const payload = payloadOf<StepOutcomeData>(event);
        if (payload) this.trackStep(event.runId, payload.status);
        return;
      }
      case "economics.cache_ratio": {
        const payload = payloadOf<EconomicsCacheRatioData>(event);
        if (payload) this.trackCacheHitRatio(event.runId, payload.ratio);
        return;
      }
      default:
        return;
    }
  }

  // -- explicit tracking -------------------------------------------------------

  /**
   * Record one model call: call counters, token counters, cost by task and
   * model, plus duration/cost histograms.
   *
   * @param facts - usage and cost facts for the call.
   */
  trackModelCall(facts: ModelCallFacts): void {
    const runLabels: MetricLabels = facts.runId !== undefined ? { runId: facts.runId } : {};
    const task = facts.task ?? "unknown";
    const taskLabels: MetricLabels = facts.runId !== undefined ? { task, runId: facts.runId } : { task };
    const modelLabels: MetricLabels =
      facts.runId !== undefined ? { model: facts.model, runId: facts.runId } : { model: facts.model };

    this.increment("model.calls", {}, 1);
    this.increment("model.calls", runLabels, 1);
    this.increment("model.tokens.input", runLabels, facts.inputTokens);
    this.increment("model.tokens.output", runLabels, facts.outputTokens);
    this.increment("model.tokens.cached_input", runLabels, facts.cachedInputTokens);
    this.increment("model.cost_usd", { task }, roundUsd(facts.costUsd));
    this.increment("model.cost_usd", taskLabels, roundUsd(facts.costUsd));
    this.increment("model.calls", { model: facts.model }, 1);
    this.increment("model.calls", modelLabels, 1);
    if (facts.modelClass !== undefined) {
      this.increment("model.calls", { modelClass: facts.modelClass }, 1);
    }

    this.observe("model.call_duration_ms", { model: facts.model }, facts.durationMs ?? 0);
    this.observe("model.cost_per_call_usd", { task }, roundUsd(facts.costUsd));
  }

  /**
   * Record one tool call outcome.
   *
   * @param tool - tool name (`fs.read`, ...).
   * @param runId - optional run label.
   * @param outcome - how the call ended.
   */
  trackToolCall(tool: string, runId: string | undefined, outcome: "succeeded" | "failed" | "denied"): void {
    this.increment("tool.calls", { tool }, 1);
    this.increment("tool.calls", { tool, outcome }, 1);
    if (runId !== undefined) {
      this.increment("tool.calls", { runId }, 1);
      this.increment("tool.calls", { runId, outcome }, 1);
    }
  }

  /**
   * Record a permission prompt resolution.
   *
   * @param runId - optional run label.
   * @param outcome - allowed (once/session/rule/auto) or denied.
   */
  trackPermission(runId: string | undefined, outcome: "allowed" | "denied"): void {
    this.increment("permission.prompts", { outcome }, 1);
    if (runId !== undefined) {
      this.increment("permission.prompts", { runId, outcome }, 1);
    }
  }

  /**
   * Record a prompt-injection suspicion flag (governance counter).
   *
   * @param runId - optional run label.
   */
  trackInjectionFlag(runId: string | undefined): void {
    this.increment("governance.injection_flags", {}, 1);
    if (runId !== undefined) {
      this.increment("governance.injection_flags", { runId }, 1);
    }
  }

  /**
   * Set the cache hit-ratio gauge (U5 SLO source). The unlabeled series
   * tracks the latest value; per-run series keep history.
   *
   * @param runId - optional run label.
   * @param ratio - cached/total input ratio in [0,1].
   */
  trackCacheHitRatio(runId: string | undefined, ratio: number): void {
    const clamped = Math.min(1, Math.max(0, ratio));
    this.setGauge("economics.cache_hit_ratio", {}, round6(clamped));
    if (runId !== undefined) {
      this.setGauge("economics.cache_hit_ratio", { runId }, round6(clamped));
    }
  }

  /**
   * Record one step outcome ("done" | "failed" | "skipped").
   *
   * @param runId - optional run label.
   * @param status - the step's terminal status.
   */
  trackStep(runId: string | undefined, status: string): void {
    this.increment("steps.by_status", { status }, 1);
    if (runId !== undefined) {
      this.increment("steps.by_status", { runId, status }, 1);
    }
  }

  // -- primitives ----------------------------------------------------------------

  /**
   * Increment a counter series.
   *
   * @param name - metric name (`model.calls`).
   * @param labels - label set; `{}` for the global series.
   * @param delta - increment (default 1).
   */
  increment(name: string, labels: MetricLabels, delta = 1): void {
    const key = seriesKey(name, labels);
    const entry = this.counters.get(key);
    if (entry) {
      entry.value += delta;
    } else {
      this.counters.set(key, { name, labels, value: delta });
    }
  }

  /**
   * Set a gauge series value.
   *
   * @param name - metric name (`economics.cache_hit_ratio`).
   * @param labels - label set.
   * @param value - the current value.
   */
  setGauge(name: string, labels: MetricLabels, value: number): void {
    this.gauges.set(seriesKey(name, labels), { name, labels, value });
  }

  /**
   * Add a sample to a histogram series.
   *
   * @param name - metric name (`model.call_duration_ms`).
   * @param labels - label set.
   * @param value - the sample.
   */
  observe(name: string, labels: MetricLabels, value: number): void {
    if (!Number.isFinite(value)) return;
    const key = seriesKey(name, labels);
    const entry = this.histograms.get(key);
    if (entry) {
      entry.samples.push(value);
      if (entry.samples.length > 10_000) entry.samples.shift(); // WHY: bound memory
    } else {
      this.histograms.set(key, { name, labels, samples: [value] });
    }
  }

  // -- reads -----------------------------------------------------------------------

  /**
   * Read a counter value (0 when absent).
   *
   * @param name - metric name.
   * @param labels - label set.
   */
  counter(name: string, labels: MetricLabels = {}): number {
    return this.counters.get(seriesKey(name, labels))?.value ?? 0;
  }

  /**
   * Read a gauge value (undefined when never set).
   *
   * @param name - metric name.
   * @param labels - label set.
   */
  gauge(name: string, labels: MetricLabels = {}): number | undefined {
    return this.gauges.get(seriesKey(name, labels))?.value;
  }

  /**
   * Compute histogram statistics for a series (zeros when absent).
   *
   * @param name - metric name.
   * @param labels - label set.
   */
  histogram(name: string, labels: MetricLabels = {}): HistogramStats {
    const entry = this.histograms.get(seriesKey(name, labels));
    return statsOf(entry?.samples ?? []);
  }

  /**
   * Deterministic snapshot: every series sorted by (name, labels).
   *
   * @returns a plain-JSON-ready snapshot for the cost dashboard.
   */
  snapshot(): MetricsSnapshot {
    return {
      counters: [...this.counters.values()].sort(compareSeries).map((e) => ({ name: e.name, labels: e.labels, value: round6(e.value) })),
      gauges: [...this.gauges.values()].sort(compareSeries).map((e) => ({ name: e.name, labels: e.labels, value: e.value })),
      histograms: [...this.histograms.entries()]
        .map(([key, entry]) => ({ key, entry }))
        .sort((a, b) => compareSeries(a.entry, b.entry))
        .map(({ entry }) => ({ name: entry.name, labels: entry.labels, stats: statsOf(entry.samples) })),
    };
  }

  /**
   * Reset the registry: one run's labeled series, or everything.
   *
   * @param runId - when given, only series labeled with this run are
   *   dropped; otherwise the registry empties completely.
   */
  reset(runId?: string): void {
    if (runId === undefined) {
      this.counters.clear();
      this.gauges.clear();
      this.histograms.clear();
      return;
    }
    dropLabeled(this.counters, runId);
    dropLabeled(this.gauges, runId);
    dropLabeled(this.histograms, runId);
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Canonical series key: `name|k1=v1,k2=v2` with sorted labels. */
function seriesKey(name: string, labels: MetricLabels): string {
  const entries = Object.entries(labels).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (entries.length === 0) return name;
  const labelStr = entries.map(([k, v]) => `${k}=${v}`).join(",");
  return `${name}|${labelStr}`;
}

/** Deterministic series order: name, then canonical label string. */
function compareSeries(
  a: { name: string; labels: MetricLabels },
  b: { name: string; labels: MetricLabels },
): number {
  const keyA = seriesKey(a.name, a.labels);
  const keyB = seriesKey(b.name, b.labels);
  return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
}

/** Drop entries whose labels include `runId=<runId>`. */
function dropLabeled<T extends { labels: MetricLabels }>(map: Map<string, T>, runId: string): void {
  for (const [key, entry] of map) {
    if (entry.labels.runId === runId) map.delete(key);
  }
}

/**
 * Nearest-rank percentile of ascending-sorted samples.
 *
 * @param sorted - samples sorted ascending.
 * @param p - percentile in [0,100].
 */
function percentileOf(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const rank = Math.ceil((p / 100) * sorted.length);
  const idx = Math.min(sorted.length - 1, Math.max(0, rank - 1));
  return sorted[idx] ?? 0;
}

/** Full statistics of a sample set (deterministic; zeros for empty). */
function statsOf(samples: readonly number[]): HistogramStats {
  if (samples.length === 0) {
    return { count: 0, sum: 0, min: 0, max: 0, mean: 0, p50: 0, p90: 0, p99: 0 };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  let sum = 0;
  for (const sample of sorted) sum += sample;
  const first = sorted[0] ?? 0;
  const last = sorted[sorted.length - 1] ?? 0;
  return {
    count: sorted.length,
    sum: round6(sum),
    min: first,
    max: last,
    mean: round6(sum / sorted.length),
    p50: percentileOf(sorted, 50),
    p90: percentileOf(sorted, 90),
    p99: percentileOf(sorted, 99),
  };
}

/** Round to 6 decimals. */
function round6(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

/** Round USD to 6 decimals (cost counters). */
function roundUsd(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}
