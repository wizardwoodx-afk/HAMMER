/**
 * Metrics bridge: wraps the core MetricsRegistry with telemetry-friendly
 * helpers (named helpers for common series, export snapshot, push metrics
 * into the event pipeline).
 */
import { MetricsRegistry, type MetricSnapshotRow } from '../../core/metrics/index.js';

export interface MetricsBridgeOptions {
  registry?: MetricsRegistry;
  /** Default labels applied to every helper call (e.g. runId). */
  defaultLabels?: Record<string, string>;
}

/**
 * TelemetryMetrics: typed facade over the registry so layers don't hand-roll
 * label conventions. Also exposes `snapshot()` for OTLP/JSON pipelines.
 */
export class MetricsBridge {
  private readonly registry: MetricsRegistry;
  private readonly defaults: Record<string, string>;

  constructor(opts: MetricsBridgeOptions = {}) {
    this.registry = opts.registry ?? new MetricsRegistry();
    this.defaults = opts.defaultLabels ?? {};
  }

  private labels(extra: Record<string, string> = {}): Record<string, string> {
    return { ...this.defaults, ...extra };
  }

  /** Count one model call (with cost attribution). */
  recordModelCall(info: { client: string; provider: string; model: string; inputTokens: number; outputTokens: number; costUsd: number; latencyMs: number }): void {
    const l = this.labels({ client: info.client, provider: info.provider, model: info.model });
    this.registry.inc('rsirals_model_calls_total', l);
    this.registry.inc('rsirals_model_input_tokens', this.labels({ model: info.model }), info.inputTokens);
    this.registry.inc('rsirals_model_output_tokens', this.labels({ model: info.model }), info.outputTokens);
    this.registry.setGauge('rsirals_model_cost_usd_total', info.costUsd, this.labels({ model: info.model }));
    this.registry.observe('rsirals_model_latency_ms', info.latencyMs, this.labels({ provider: info.provider }));
  }

  /** Count tool executions. */
  recordToolCall(info: { name: string; ok: boolean; durationMs: number }): void {
    const l = this.labels({ tool: info.name, ok: String(info.ok) });
    this.registry.inc('rsirals_tool_calls_total', l);
    this.registry.observe('rsirals_tool_duration_ms', info.durationMs, this.labels({ tool: info.name }));
  }

  /** Record layer spend (per-purpose FinOps hook). */
  recordLayerSpend(layer: string, costUsd: number): void {
    this.registry.inc('rsirals_layer_spend_usd', this.labels({ layer }), costUsd);
  }

  /** Training metrics (L2). */
  recordTraining(info: { reward: number; kl: number; loss: number; step: number }): void {
    this.registry.setGauge('rsirals_training_reward', info.reward, this.labels({ step: String(info.step) }));
    this.registry.setGauge('rsirals_training_kl', info.kl, this.labels({ step: String(info.step) }));
    this.registry.setGauge('rsirals_training_loss', info.loss, this.labels({ step: String(info.step) }));
  }

  /** Reflection metrics (L1). */
  recordReflection(info: { skillsCreated: number; insights: number; durationMs: number }): void {
    this.registry.inc('rsirals_reflections_total', this.labels());
    this.registry.inc('rsirals_skills_created_total', this.labels(), info.skillsCreated);
    this.registry.observe('rsirals_reflection_duration_ms', info.durationMs, this.labels());
  }

  raw(): MetricsRegistry {
    return this.registry;
  }

  /** Export the registry snapshot as JSON rows. */
  snapshot(): MetricSnapshotRow[] {
    return this.registry.snapshot();
  }

  /** Prometheus text exposition (delegates to registry). */
  prometheus(): string {
    return this.registry.prometheus();
  }
}
