/**
 * Runtime progress service (blueprint §6.2): live run progress projection
 * the renderer renders — step states, budget gauges, current activity,
 * and a change-feed assembled from the event log without extra engine
 * state. Read-only over durable data; crash-safe by construction.
 */

import {
  formatDurationMs,
  type EventEnvelopeJson,
  type RunEventEnvelope,
  type RunStatus,
} from "@co-think/contracts";
import type { RunRepository, InvocationRepository, UsageRepository } from "@co-think/storage";

export type StepView = {
  readonly stepId: string;
  readonly title: string;
  readonly status: "planned" | "ready" | "running" | "waiting" | "verified" | "failed" | "skipped";
  readonly lastEventAt: string;
  readonly attempts: number;
};

export interface RunProgressView {
  readonly runId: string;
  readonly status: RunStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly elapsedMs: number;
  readonly steps: readonly StepView[];
  readonly completedSteps: number;
  readonly totalSteps: number;
  readonly toolCalls: number;
  readonly failedToolCalls: number;
  readonly modelCalls: number;
  readonly budget: {
    readonly toolCalls: { used: number; limit: number };
    readonly modelCalls: { used: number; limit: number };
    readonly wallTimeSeconds: { used: number; limit: number };
    readonly costMicros: { used: number; limit: number | null };
  };
  readonly currentActivity: string | null;
  readonly awaitingUser: boolean;
}

export class ProgressService {
  private readonly runs: RunRepository;
  private readonly invocations: InvocationRepository;
  private readonly usage: UsageRepository;
  private readonly stepTitles: Map<string, Map<string, string>> = new Map();

  constructor(deps: { runs: RunRepository; invocations: InvocationRepository; usage: UsageRepository }) {
    this.runs = deps.runs;
    this.invocations = deps.invocations;
    this.usage = deps.usage;
  }

  /** Feed plan step titles so views show names, not just ids. */
  noteStepTitles(runId: string, titles: Readonly<Record<string, string>>): void {
    this.stepTitles.set(runId, new Map(Object.entries(titles)));
  }

  /** Build the live progress view from events + repositories. */
  project(runId: string, events: readonly RunEventEnvelope[] | readonly EventEnvelopeJson[]): RunProgressView | null {
    const run = this.runs.get(runId);
    if (run === null) {
      return null;
    }
    const stepStates = new Map<string, { status: StepView["status"]; at: string }>();
    const attempts = new Map<string, number>();
    const titles = this.stepTitles.get(runId) ?? new Map<string, string>();

    let currentActivity: string | null = null;
    for (const event of events) {
      switch (event.type) {
        case "step.status": {
          const payload = event.payload as { stepId: string; to: StepView["status"] };
          stepStates.set(payload.stepId, { status: payload.to, at: event.recordedAt });
          break;
        }
        case "tool.invocation.started": {
          const payload = event.payload as { toolId: string };
          attempts.set(payload.toolId, (attempts.get(payload.toolId) ?? 0) + 1);
          currentActivity = `${payload.toolId} running`;
          break;
        }
        case "tool.invocation.completed": {
          const payload = event.payload as { status: string; toolId: string };
          currentActivity = payload.status === "succeeded" ? null : `${payload.toolId} ${payload.status}`;
          break;
        }
        case "run.status-changed": {
          const payload = event.payload as { to: RunStatus };
          if (payload.to === "running") {
            currentActivity = currentActivity ?? "working";
          }
          break;
        }
        default:
          break;
      }
    }

    // Step list: union of observed steps + known titles.
    const stepIds = new Set<string>([...stepStates.keys(), ...titles.keys()]);
    const steps: StepView[] = [...stepIds]
      .sort((a, b) => a.localeCompare(b))
      .map((stepId) => {
        const state = stepStates.get(stepId);
        return {
          stepId,
          title: titles.get(stepId) ?? stepId,
          status: state?.status ?? "planned",
          lastEventAt: state?.at ?? run.createdAt,
          attempts: 0,
        };
      });

    const invocationRows = this.invocations.listForRun(runId);
    const usageTotals = this.usage.totalsForRun(runId);
    const elapsedMs = Math.max(0, Date.parse(run.updatedAt) - Date.parse(run.createdAt));

    return {
      runId,
      status: run.status,
      createdAt: run.createdAt,
      updatedAt: run.updatedAt,
      elapsedMs,
      steps,
      completedSteps: steps.filter((step) => step.status === "verified").length,
      totalSteps: steps.length,
      toolCalls: invocationRows.length,
      failedToolCalls: invocationRows.filter((row) => row.status === "failed").length,
      modelCalls: usageTotals.calls,
      budget: {
        toolCalls: { used: invocationRows.length, limit: run.budget.maxToolCalls },
        modelCalls: { used: usageTotals.calls, limit: run.budget.maxModelCalls },
        wallTimeSeconds: { used: Math.floor(elapsedMs / 1000), limit: run.budget.maxWallTimeSeconds },
        costMicros: { used: usageTotals.costMicros ?? 0, limit: run.budget.maxCostMicros },
      },
      currentActivity,
      awaitingUser: run.status === "awaiting-plan-approval" || run.status === "awaiting-action-approval" || run.status === "awaiting-user-input",
    };
  }

  /** Compact one-line status for lists (cheaper than the full view). */
  statusLine(view: RunProgressView): string {
    const parts: string[] = [];
    if (view.awaitingUser) {
      parts.push("waiting on you");
    } else if (view.currentActivity !== null) {
      parts.push(view.currentActivity);
    }
    parts.push(`${view.completedSteps}/${view.totalSteps} steps`);
    parts.push(`${view.toolCalls} tool calls`);
    parts.push(formatDurationMs(view.elapsedMs));
    return parts.join(" · ");
  }

  /** Budget utilization as 0..1 fractions (for gauges). */
  budgetFractions(view: RunProgressView): { toolCalls: number; modelCalls: number; wallTime: number; cost: number | null } {
    return {
      toolCalls: view.budget.toolCalls.limit === 0 ? 0 : view.budget.toolCalls.used / view.budget.toolCalls.limit,
      modelCalls: view.budget.modelCalls.limit === 0 ? 0 : view.budget.modelCalls.used / view.budget.modelCalls.limit,
      wallTime: view.budget.wallTimeSeconds.limit === 0 ? 0 : view.budget.wallTimeSeconds.used / view.budget.wallTimeSeconds.limit,
      cost: view.budget.costMicros.limit === null ? null : view.budget.costMicros.used / view.budget.costMicros.limit,
    };
  }
}

/**
 * Metrics wiring (blueprint §8.3): engine-side tap that converts events
 * into metric records on the storage sink. The coordinator emits; this
 * service records — keeping metric vocabulary in one place.
 */

import type { MetricSink, MetricKind } from "@co-think/contracts";

export class EventMetricsTap {
  private readonly sink: MetricSink;
  private readonly timings = new Map<string, number>();

  constructor(sink: MetricSink) {
    this.sink = sink;
  }

  observe(event: RunEventEnvelope | EventEnvelopeJson): void {
    const payload = event.payload as Record<string, unknown>;
    switch (event.type) {
      case "run.status-changed": {
        const to = String(payload.to);
        const kind: MetricKind | null =
          to === "running" ? "run.started" :
          to === "completed" ? "run.completed" :
          to === "partial" ? "run.partial" :
          to === "blocked" ? "run.blocked" :
          to === "failed" ? "run.failed" :
          to === "cancelled" ? "run.cancelled" :
          null;
        if (kind !== null) {
          this.sink.record({ kind, at: event.recordedAt, durationMs: null, labels: {} });
        }
        break;
      }
      case "tool.invocation.started":
        this.timings.set(String(payload.invocationId), Date.now());
        break;
      case "tool.invocation.completed": {
        const startedAt = this.timings.get(String(payload.invocationId));
        this.timings.delete(String(payload.invocationId));
        const durationMs = startedAt === undefined ? null : Date.now() - startedAt;
        this.sink.record({ kind: "tool.invocation", at: event.recordedAt, durationMs, labels: {} });
        if (payload.status === "failed") {
          this.sink.record({ kind: "tool.failure", at: event.recordedAt, durationMs, labels: { code: String(payload.errorCode ?? "") } });
        }
        break;
      }
      case "approval.requested":
        this.sink.record({ kind: "approval.requested", at: event.recordedAt, durationMs: null, labels: { risk: String(payload.risk) } });
        break;
      case "approval.granted":
        this.sink.record({ kind: "approval.granted", at: event.recordedAt, durationMs: null, labels: {} });
        break;
      case "approval.rejected":
        this.sink.record({ kind: "approval.rejected", at: event.recordedAt, durationMs: null, labels: {} });
        break;
      case "action.denied":
        this.sink.record({ kind: "policy.denied", at: event.recordedAt, durationMs: null, labels: { code: String(payload.code) } });
        break;
      case "budget.exceeded":
        this.sink.record({ kind: "budget.exceeded", at: event.recordedAt, durationMs: null, labels: { resource: String(payload.resource) } });
        break;
      case "loop.detected":
        this.sink.record({ kind: "loop.detected", at: event.recordedAt, durationMs: null, labels: { toolId: String(payload.toolId) } });
        break;
      case "security.injection-flagged":
        this.sink.record({ kind: "injection.flagged", at: event.recordedAt, durationMs: null, labels: { source: String(payload.source) } });
        break;
      case "capsule.exported":
        this.sink.record({ kind: "capsule.exported", at: event.recordedAt, durationMs: null, labels: {} });
        break;
      case "capsule.imported":
        this.sink.record({ kind: "capsule.imported", at: event.recordedAt, durationMs: null, labels: {} });
        break;
      default:
        break;
    }
  }
}
