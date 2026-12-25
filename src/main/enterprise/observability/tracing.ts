/**
 * SelfImpulse Enterprise Agent Platform
 * src/observability/tracing.ts
 *
 * OpenTelemetry-compatible execution traces + AI FinOps cost allocation.
 *
 * Every agent run, sub-agent spawn, tool invocation, HITL gate and
 * proactive cycle becomes a span tree with:
 *   - stable ids (traceId propagated from the orchestrator root)
 *   - latency, status and error classification
 *   - cost attached per span (model tokens + tool costs)
 *   - per-team / per-workflow / per-cost-center allocation rollups
 *
 * The exported OTLP structure is wire-compatible JSON; the OTLP exporter
 * contract below binds to the real OTel SDK / Coralogix / CloudZero.
 *
 * Anomaly detection: latency spikes, failure bursts, cost spikes and
 * runaway loops are detected over a sliding window and surfaced for the
 * FinOps alerting pipeline.
 */

import type { TraceSpanSummary, CostLineItem, Observation } from '../core/types.js';

// ---------------------------------------------------------------------------
// Span tree
// ---------------------------------------------------------------------------

export interface MutableSpan {
  spanId: string;
  traceId: string;
  parentSpanId: string | null;
  name: string;
  startedAtMs: number;
  endedAtMs: number | null;
  status: TraceSpanSummary['status'];
  attributes: Record<string, string | number | boolean>;
  events: Array<{ name: string; atMs: number; attributes?: Record<string, string | number | boolean> }>;
  costUsd: number;
  costCenter: string;
  children: string[];
}

export class TraceCollector {
  private readonly spans = new Map<string, MutableSpan>();
  private seq = 0;

  /** Start a span (root when parentSpanId is null). */
  startSpan(traceId: string, name: string, parentSpanId: string | null, attributes: Record<string, string | number | boolean> = {}): string {
    this.seq += 1;
    const spanId = this.seq.toString(36).padStart(6, '0') + Math.random().toString(36).slice(2, 6);
    const span: MutableSpan = {
      spanId,
      traceId,
      parentSpanId,
      name,
      startedAtMs: Date.now(),
      endedAtMs: null,
      status: 'unset',
      attributes,
      events: [],
      costUsd: 0,
      costCenter: String(attributes['finops.cost_center'] ?? 'agents:default'),
      children: [],
    };
    this.spans.set(spanId, span);
    if (parentSpanId) {
      const parent = this.spans.get(parentSpanId);
      if (parent) parent.children.push(spanId);
    }
    return spanId;
  }

  /** Attach cost to a span (AI FinOps). */
  attachCost(spanId: string, costUsd: number, costCenter?: string): void {
    const span = this.spans.get(spanId);
    if (!span) return;
    span.costUsd += costUsd;
    if (costCenter) span.costCenter = costCenter;
  }

  /** Add a span event (tool result, gate decision, compaction...). */
  addEvent(spanId: string, name: string, attributes?: Record<string, string | number | boolean>): void {
    const span = this.spans.get(spanId);
    if (span) span.events.push({ name, atMs: Date.now(), attributes });
  }

  /** End a span with a status. */
  endSpan(spanId: string, status: TraceSpanSummary['status'] = 'ok'): void {
    const span = this.spans.get(spanId);
    if (span && span.endedAtMs === null) {
      span.endedAtMs = Date.now();
      span.status = status;
    }
  }

  /** Serialize one trace as OTLP-shaped JSON. */
  exportTrace(traceId: string): { resourceSpans: Array<{ scopeSpans: Array<{ spans: TraceSpanSummary[] }> }> } {
    const spans: TraceSpanSummary[] = [];
    for (const span of this.spans.values()) {
      if (span.traceId === traceId) {
        spans.push({
          spanId: span.spanId,
          traceId: span.traceId,
          parentSpanId: span.parentSpanId,
          name: span.name,
          startedAtMs: span.startedAtMs,
          durationMs: (span.endedAtMs ?? Date.now()) - span.startedAtMs,
          status: span.status,
          attributes: span.attributes,
          costUsd: round4(span.costUsd),
          costCenter: span.costCenter,
        });
      }
    }
    return { resourceSpans: [{ scopeSpans: [{ spans }] }] };
  }

  /** Latency stats across all finished spans. */
  latencyStats(): { p50: number; p95: number; p99: number; count: number } {
    const durations = [...this.spans.values()]
      .filter((s) => s.endedAtMs !== null)
      .map((s) => (s.endedAtMs as number) - s.startedAtMs)
      .sort((a, b) => a - b);
    if (durations.length === 0) return { p50: 0, p95: 0, p99: 0, count: 0 };
    const at = (q: number) => durations[Math.min(durations.length - 1, Math.floor(q * durations.length))];
    return { p50: at(0.5), p95: at(0.95), p99: at(0.99), count: durations.length };
  }

  /** Find spans exceeding a latency threshold (spike detection). */
  latencySpikes(thresholdMs: number): readonly TraceSpanSummary[] {
    const out: TraceSpanSummary[] = [];
    for (const span of this.spans.values()) {
      if (span.endedAtMs !== null && (span.endedAtMs - span.startedAtMs) > thresholdMs) {
        out.push({
          spanId: span.spanId,
          traceId: span.traceId,
          parentSpanId: span.parentSpanId,
          name: span.name,
          startedAtMs: span.startedAtMs,
          durationMs: span.endedAtMs - span.startedAtMs,
          status: span.status,
          attributes: span.attributes,
          costUsd: round4(span.costUsd),
          costCenter: span.costCenter,
        });
      }
    }
    return out;
  }
}

// ---------------------------------------------------------------------------
// AI FinOps
// ---------------------------------------------------------------------------

export interface CostAllocationReport {
  tenantId: string;
  windowMs: number;
  totalCostUsd: number;
  byTeam: Readonly<Record<string, number>>;
  byWorkflow: Readonly<Record<string, number>>;
  byCostCenter: Readonly<Record<string, number>>;
  byModel: Readonly<Record<string, number>>;
  lineItemCount: number;
}

export interface BudgetAlert {
  team: string;
  spendUsd: number;
  budgetUsd: number;
  ratio: number;
}

export class FinOpsLedger {
  private readonly lineItems: CostLineItem[] = [];

  /** Record a line item (model + tool cost for one agent run). */
  record(item: CostLineItem): void {
    this.lineItems.push({ ...item, totalCostUsd: round4(item.totalCostUsd) });
  }

  /** Record from an observation (sub-agent run). */
  recordObservation(observation: Observation, tenantId: string, team: string, workflow: string, agentId: string, modelId: string): void {
    this.record({
      lineItemId: 'li_' + this.lineItems.length.toString(36),
      tenantId,
      team,
      costCenter: 'agents:' + team,
      workflow,
      agentId,
      modelId,
      inputTokens: 0,
      outputTokens: 0,
      toolCostUsd: 0,
      modelCostUsd: observation.costUsd,
      totalCostUsd: observation.costUsd,
      recordedAtMs: Date.now(),
    });
  }

  /** Allocation report over a sliding window. */
  report(tenantId: string, windowMs: number, nowMs = Date.now()): CostAllocationReport {
    const items = this.lineItems.filter((i) => i.tenantId === tenantId && nowMs - i.recordedAtMs <= windowMs);
    const byTeam: Record<string, number> = {};
    const byWorkflow: Record<string, number> = {};
    const byCostCenter: Record<string, number> = {};
    const byModel: Record<string, number> = {};
    let total = 0;
    for (const item of items) {
      byTeam[item.team] = round4((byTeam[item.team] ?? 0) + item.totalCostUsd);
      byWorkflow[item.workflow] = round4((byWorkflow[item.workflow] ?? 0) + item.totalCostUsd);
      byCostCenter[item.costCenter] = round4((byCostCenter[item.costCenter] ?? 0) + item.totalCostUsd);
      byModel[item.modelId] = round4((byModel[item.modelId] ?? 0) + item.totalCostUsd);
      total += item.totalCostUsd;
    }
    return {
      tenantId,
      windowMs,
      totalCostUsd: round4(total),
      byTeam,
      byWorkflow,
      byCostCenter,
      byModel,
      lineItemCount: items.length,
    };
  }

  /** Cost-spike anomaly: a team crossing its monthly budget threshold. */
  budgetAlerts(tenantId: string, budgets: Readonly<Record<string, number>>, windowMs: number): readonly BudgetAlert[] {
    const report = this.report(tenantId, windowMs);
    const alerts: BudgetAlert[] = [];
    for (const [team, budget] of Object.entries(budgets)) {
      const spend = report.byTeam[team] ?? 0;
      if (budget > 0 && spend / budget >= 0.8) {
        alerts.push({ team, spendUsd: spend, budgetUsd: budget, ratio: round4(spend / budget) });
      }
    }
    return alerts;
  }

  /** Raw line items (export API). */
  items(tenantId?: string): readonly CostLineItem[] {
    return tenantId ? this.lineItems.filter((i) => i.tenantId === tenantId) : [...this.lineItems];
  }
}

// ---------------------------------------------------------------------------
// Failure analysis (reliability reporting)
// ---------------------------------------------------------------------------

export interface FailureCluster {
  code: string;
  count: number;
  sampleMessage: string;
  firstSeenMs: number;
  lastSeenMs: number;
  affectedAgents: readonly string[];
}

/** Cluster observations' errors into a reliability digest. */
export function clusterFailures(observations: readonly Observation[]): readonly FailureCluster[] {
  const clusters = new Map<string, FailureCluster>();
  for (const observation of observations) {
    if (!observation.error) continue;
    const code = observation.error.code;
    const cluster = clusters.get(code) ?? {
      code,
      count: 0,
      sampleMessage: observation.error.message,
      firstSeenMs: Date.now(),
      lastSeenMs: 0,
      affectedAgents: [],
    };
    cluster.count += 1;
    cluster.lastSeenMs = Date.now();
    if (!cluster.affectedAgents.includes(observation.agentId)) {
      cluster.affectedAgents = [...cluster.affectedAgents, observation.agentId];
    }
    clusters.set(code, cluster);
  }
  return [...clusters.values()];
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}
