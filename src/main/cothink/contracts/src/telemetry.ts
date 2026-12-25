/**
 * Local telemetry contracts (blueprint §8.3): counters and metrics the app
 * tracks locally. Default off for any external sharing; no document
 * contents ever leave the device in telemetry payloads.
 */

import { z } from "zod/v3";

export const METRIC_KINDS = [
  "run.started",
  "run.completed",
  "run.partial",
  "run.blocked",
  "run.failed",
  "run.cancelled",
  "tool.invocation",
  "tool.failure",
  "tool.retry",
  "approval.requested",
  "approval.granted",
  "approval.rejected",
  "approval.expired",
  "policy.denied",
  "policy.path-blocked",
  "injection.flagged",
  "budget.exceeded",
  "loop.detected",
  "provider.error",
  "capsule.exported",
  "capsule.imported",
  "recovery.resolved",
  "verification.deferred",
] as const;
export type MetricKind = (typeof METRIC_KINDS)[number];

export function isMetricKind(value: unknown): value is MetricKind {
  return typeof value === "string" && (METRIC_KINDS as readonly string[]).includes(value);
}

export const MetricEventSchema = z
  .object({
    kind: z.enum(METRIC_KINDS),
    at: z.string().min(1),
    durationMs: z.number().int().nonnegative().nullable(),
    labels: z.record(z.string().max(120)).refine((labels) => Object.keys(labels).length <= 8, "at most 8 labels"),
  })
  .strict();
export type MetricEvent = z.infer<typeof MetricEventSchema>;

export interface MetricCounters {
  readonly runsStarted: number;
  readonly runsCompleted: number;
  readonly runsPartial: number;
  readonly runsBlocked: number;
  readonly runsFailed: number;
  readonly runsCancelled: number;
  readonly toolInvocations: number;
  readonly toolFailures: number;
  readonly toolRetries: number;
  readonly approvalsRequested: number;
  readonly approvalsGranted: number;
  readonly approvalsRejected: number;
  readonly policyDenials: number;
  readonly injectionFlags: number;
  readonly budgetExceeded: number;
  readonly loopsDetected: number;
  readonly providerErrors: number;
  readonly capsulesExported: number;
  readonly capsulesImported: number;
  readonly recoveriesResolved: number;
}

export function emptyCounters(): MetricCounters {
  return {
    runsStarted: 0,
    runsCompleted: 0,
    runsPartial: 0,
    runsBlocked: 0,
    runsFailed: 0,
    runsCancelled: 0,
    toolInvocations: 0,
    toolFailures: 0,
    toolRetries: 0,
    approvalsRequested: 0,
    approvalsGranted: 0,
    approvalsRejected: 0,
    policyDenials: 0,
    injectionFlags: 0,
    budgetExceeded: 0,
    loopsDetected: 0,
    providerErrors: 0,
    capsulesExported: 0,
    capsulesImported: 0,
    recoveriesResolved: 0,
  };
}

/** Latency window with p50/p95 computed from a bounded sample. */
export class LatencyWindow {
  private readonly samples: number[] = [];
  private readonly maxSamples: number;

  constructor(maxSamples = 500) {
    this.maxSamples = maxSamples;
  }

  record(ms: number): void {
    this.samples.push(Math.max(0, Math.trunc(ms)));
    if (this.samples.length > this.maxSamples) {
      this.samples.shift();
    }
  }

  percentile(fraction: number): number | null {
    if (this.samples.length === 0) {
      return null;
    }
    const sorted = [...this.samples].sort((a, b) => a - b);
    const index = Math.min(sorted.length - 1, Math.max(0, Math.floor(fraction * sorted.length)));
    return sorted[index] ?? null;
  }

  count(): number {
    return this.samples.length;
  }
}

export interface MetricRecord {
  readonly kind: MetricKind;
  readonly at: string;
  readonly durationMs: number | null;
  readonly labels: Readonly<Record<string, string>>;
}

/** Sink interface: the storage layer persists; tests use memory. */
export interface MetricSink {
  record(event: MetricRecord): void;
  snapshot(): MetricCounters;
  latency(kind: string): LatencyWindow | null;
}
