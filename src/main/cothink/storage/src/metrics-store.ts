/**
 * Local telemetry store (blueprint §8.3): bounded metric event log +
 * aggregate counters + latency windows. Local-only by construction: the
 * repository writes to SQLite, nothing sends anywhere.
 */

import {
  isMetricKind,
  LatencyWindow,
  emptyCounters,
  type MetricCounters,
  type MetricEvent,
  type MetricKind,
  type MetricSink,
} from "@co-think/contracts";
import type { SqliteDatabase } from "./db.js";

export interface MetricRow {
  readonly id: number;
  readonly kind: string;
  readonly at: string;
  readonly durationMs: number | null;
  readonly labelsJson: string;
}

const MAX_ROWS = 20_000;
const LATENCY_KINDS: readonly string[] = ["tool.invocation", "provider.error", "approval.requested"];

export class SqliteMetricStore implements MetricSink {
  private readonly db: SqliteDatabase;
  private readonly windows = new Map<string, LatencyWindow>();
  private counters: MetricCounters = emptyCounters();
  private countersLoaded = false;

  constructor(db: SqliteDatabase) {
    this.db = db;
  }

  record(event: MetricEvent): void {
    if (!isMetricKind(event.kind)) {
      return;
    }
    this.db
      .prepare(`INSERT INTO metric_events (kind, at, duration_ms, labels_json) VALUES (?, ?, ?, ?)`)
      .run(event.kind, event.at, event.durationMs, JSON.stringify(event.labels ?? {}));
    if (event.durationMs !== null && LATENCY_KINDS.includes(event.kind)) {
      const window = this.windowFor(event.kind);
      if (window !== undefined) {
        window.record(event.durationMs);
      }
    }
    this.bumpCounter(event.kind);
    this.prune();
  }

  snapshot(): MetricCounters {
    if (!this.countersLoaded) {
      this.recount();
    }
    return this.counters;
  }

  latency(kind: string): LatencyWindow | null {
    return this.windows.get(kind) ?? null;
  }

  /** Recent metric rows for the UI, newest first. */
  recent(limit: number): readonly MetricRow[] {
    const rows = this.db
      .prepare(`SELECT rowid AS id, kind, at, duration_ms, labels_json FROM metric_events ORDER BY rowid DESC LIMIT ?`)
      .all(Math.min(Math.max(1, limit), 1000)) as Record<string, unknown>[];
    return rows.map((row) => ({
      id: Number(row.id),
      kind: String(row.kind),
      at: String(row.at),
      durationMs: row.duration_ms === null || row.duration_ms === undefined ? null : Number(row.duration_ms),
      labelsJson: String(row.labels_json),
    }));
  }

  /** Counters grouped by day for sparklines. */
  dailyCounts(days: number): readonly { readonly day: string; readonly count: number }[] {
    const rows = this.db
      .prepare(
        `SELECT substr(at, 1, 10) AS day, COUNT(*) AS n FROM metric_events
         WHERE at >= ? GROUP BY day ORDER BY day`,
      )
      .all(cutoffIso(days)) as { day: string; n: number }[];
    return rows.map((row) => ({ day: row.day, count: Number(row.n) }));
  }

  countByKind(kind: MetricKind): number {
    const row = this.db.prepare(`SELECT COUNT(*) AS n FROM metric_events WHERE kind = ?`).get(kind) as { n: number };
    return Number(row.n);
  }

  latencyPercentile(kind: string, fraction: number): number | null {
    const window = this.windows.get(kind);
    if (window !== undefined && window.count() > 0) {
      return window.percentile(fraction);
    }
    const rows = this.db
      .prepare(`SELECT duration_ms FROM metric_events WHERE kind = ? AND duration_ms IS NOT NULL ORDER BY duration_ms`)
      .all(kind) as { duration_ms: number }[];
    if (rows.length === 0) {
      return null;
    }
    const index = Math.min(rows.length - 1, Math.max(0, Math.floor(fraction * rows.length)));
    return Number(rows[index]!.duration_ms);
  }

  private windowFor(kind: string): LatencyWindow | undefined {
    const existing = this.windows.get(kind);
    if (existing !== undefined) {
      return existing;
    }
    const created = new LatencyWindow();
    this.windows.set(kind, created);
    return created;
  }

  private bumpCounter(kind: MetricKind): void {
    if (!this.countersLoaded) {
      this.recount();
      return;
    }
    const next = { ...this.counters };
    switch (kind) {
      case "run.started": next.runsStarted += 1; break;
      case "run.completed": next.runsCompleted += 1; break;
      case "run.partial": next.runsPartial += 1; break;
      case "run.blocked": next.runsBlocked += 1; break;
      case "run.failed": next.runsFailed += 1; break;
      case "run.cancelled": next.runsCancelled += 1; break;
      case "tool.invocation": next.toolInvocations += 1; break;
      case "tool.failure": next.toolFailures += 1; break;
      case "tool.retry": next.toolRetries += 1; break;
      case "approval.requested": next.approvalsRequested += 1; break;
      case "approval.granted": next.approvalsGranted += 1; break;
      case "approval.rejected": next.approvalsRejected += 1; break;
      case "policy.denied":
      case "policy.path-blocked":
        next.policyDenials += 1;
        break;
      case "injection.flagged": next.injectionFlags += 1; break;
      case "budget.exceeded": next.budgetExceeded += 1; break;
      case "loop.detected": next.loopsDetected += 1; break;
      case "provider.error": next.providerErrors += 1; break;
      case "capsule.exported": next.capsulesExported += 1; break;
      case "capsule.imported": next.capsulesImported += 1; break;
      case "recovery.resolved": next.recoveriesResolved += 1; break;
      case "approval.expired": break;
      case "verification.deferred": break;
    }
    this.counters = next;
  }

  private recount(): void {
    const rows = this.db.prepare(`SELECT kind, COUNT(*) AS n FROM metric_events GROUP BY kind`).all() as { kind: string; n: number }[];
    const counts = new Map(rows.map((row) => [row.kind, Number(row.n)]));
    const get = (kind: string): number => counts.get(kind) ?? 0;
    this.counters = {
      runsStarted: get("run.started"),
      runsCompleted: get("run.completed"),
      runsPartial: get("run.partial"),
      runsBlocked: get("run.blocked"),
      runsFailed: get("run.failed"),
      runsCancelled: get("run.cancelled"),
      toolInvocations: get("tool.invocation"),
      toolFailures: get("tool.failure"),
      toolRetries: get("tool.retry"),
      approvalsRequested: get("approval.requested"),
      approvalsGranted: get("approval.granted"),
      approvalsRejected: get("approval.rejected"),
      policyDenials: get("policy.denied") + get("policy.path-blocked"),
      injectionFlags: get("injection.flagged"),
      budgetExceeded: get("budget.exceeded"),
      loopsDetected: get("loop.detected"),
      providerErrors: get("provider.error"),
      capsulesExported: get("capsule.exported"),
      capsulesImported: get("capsule.imported"),
      recoveriesResolved: get("recovery.resolved"),
    };
    this.countersLoaded = true;
  }

  private prune(): void {
    const row = this.db.prepare(`SELECT COUNT(*) AS n FROM metric_events`).get() as { n: number };
    if (Number(row.n) > MAX_ROWS) {
      this.db
        .prepare(`DELETE FROM metric_events WHERE rowid IN (SELECT rowid FROM metric_events ORDER BY rowid ASC LIMIT ?)`)
        .run(Number(row.n) - MAX_ROWS);
    }
  }
}

function cutoffIso(days: number): string {
  return new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();
}
