/**
 * Event query engine: derived projections over the append-only log that the
 * UI and analyses need — run timelines with filtering, per-step rollups,
 * tool invocation statistics, and approval decision audits. All read-only.
 */

import type { SqliteDatabase } from "./db.js";
import type { RunEventEnvelope } from "@co-think/contracts";

export type EventKindFilter =
  | "all"
  | "user-visible"
  | "actions"
  | "approvals"
  | "artifacts"
  | "errors";

const FILTER_TYPES: Readonly<Record<EventKindFilter, readonly string[] | null>> = {
  all: null,
  "user-visible": ["user.message", "assistant.message", "run.status-changed", "plan.proposed", "run.completed", "run.partial", "run.blocked", "run.failed"],
  actions: ["action.proposed", "action.validated", "action.authorized", "action.denied", "tool.invocation.started", "tool.invocation.completed", "observation.recorded"],
  approvals: ["approval.requested", "approval.granted", "approval.rejected", "approval.expired", "approval.consumed"],
  artifacts: ["artifact.registered", "artifact.changed", "artifact.verified"],
  errors: ["action.denied", "tool.invocation.completed", "run.failed", "run.blocked", "loop.detected", "budget.exceeded"],
};

export interface TimelineEntry {
  readonly seq: number;
  readonly type: string;
  readonly recordedAt: string;
  readonly payloadJson: string;
}

export interface TimelineOptions {
  readonly filter: EventKindFilter;
  readonly limit: number;
}

export interface ToolUsageStat {
  readonly toolId: string;
  readonly invocations: number;
  readonly failures: number;
  readonly avgBytes: number;
}

export interface ApprovalAuditEntry {
  readonly approvalId: string;
  readonly actionId: string;
  readonly decision: string;
  readonly createdAt: string;
  readonly decidedAt: string | null;
  readonly risk: string;
}

export interface StepRollup {
  readonly stepId: string;
  readonly terminalStatus: string | null;
  readonly firstAt: string;
  readonly lastAt: string;
  readonly eventCount: number;
}

export interface RunEventStats {
  readonly totalEvents: number;
  readonly spanSeconds: number;
  readonly byTypeTop: readonly { readonly type: string; readonly count: number }[];
}

export class EventQueryService {
  private readonly db: SqliteDatabase;

  constructor(db: SqliteDatabase) {
    this.db = db;
  }

  /** Filtered timeline (payload JSON kept raw; renderer parses per type). */
  timeline(runId: string, options: TimelineOptions): readonly TimelineEntry[] {
    const allowed = FILTER_TYPES[options.filter];
    const limit = Math.min(Math.max(1, options.limit), 2000);
    if (allowed === null) {
      const rows = this.db
        .prepare(`SELECT seq, event_type, recorded_at, payload_json FROM run_events WHERE run_id = ? ORDER BY seq DESC LIMIT ?`)
        .all(runId, limit) as Record<string, unknown>[];
      return rows.map((row) => this.rowToEntry(row)).reverse();
    }
    const placeholders = allowed.map(() => "?").join(",");
    const rows = this.db
      .prepare(`SELECT seq, event_type, recorded_at, payload_json FROM run_events WHERE run_id = ? AND event_type IN (${placeholders}) ORDER BY seq DESC LIMIT ?`)
      .all(runId, ...allowed, limit) as Record<string, unknown>[];
    return rows.map((row) => this.rowToEntry(row)).reverse();
  }

  /** Per-step rollup derived from step.status events. */
  stepRollups(runId: string): readonly StepRollup[] {
    const rows = this.db
      .prepare(
        `SELECT payload_json, MIN(recorded_at) AS first_at, MAX(recorded_at) AS last_at, COUNT(*) AS n
         FROM run_events WHERE run_id = ? AND event_type = 'step.status'
         GROUP BY json_extract(payload_json, '$.stepId')`,
      )
      .all(runId) as Record<string, unknown>[];
    const terminal = new Map<string, string>();
    // Last transition wins: query ordered by seq within the group.
    const lastTransitions = this.db
      .prepare(
        `SELECT payload_json FROM run_events WHERE run_id = ? AND event_type = 'step.status' ORDER BY seq`,
      )
      .all(runId) as { payload_json: string }[];
    for (const row of lastTransitions) {
      const payload = JSON.parse(row.payload_json) as { stepId?: string; to?: string };
      if (typeof payload.stepId === "string" && typeof payload.to === "string") {
        terminal.set(payload.stepId, payload.to);
      }
    }
    return rows.map((row) => {
      const payload = JSON.parse(String(row.payload_json)) as { stepId?: string };
      const stepId = typeof payload.stepId === "string" ? payload.stepId : "?";
      return {
        stepId,
        terminalStatus: terminal.get(stepId) ?? null,
        firstAt: String(row.first_at),
        lastAt: String(row.last_at),
        eventCount: Number(row.n),
      };
    }).sort((a, b) => a.stepId.localeCompare(b.stepId));
  }

  /** Tool usage stats for a run (or all runs when runId is null). */
  toolUsage(runId: string | null): readonly ToolUsageStat[] {
    const rows =
      runId === null
        ? (this.db
            .prepare(
              `SELECT tool_id, COUNT(*) AS n, SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failures, AVG(output_bytes) AS avg_bytes
               FROM tool_invocations GROUP BY tool_id ORDER BY n DESC`,
            )
            .all() as Record<string, unknown>[])
        : (this.db
            .prepare(
              `SELECT tool_id, COUNT(*) AS n, SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failures, AVG(output_bytes) AS avg_bytes
               FROM tool_invocations WHERE run_id = ? GROUP BY tool_id ORDER BY n DESC`,
            )
            .all(runId) as Record<string, unknown>[]);
    return rows.map((row) => ({
      toolId: String(row.tool_id),
      invocations: Number(row.n),
      failures: Number(row.failures ?? 0),
      avgBytes: Math.round(Number(row.avg_bytes ?? 0)),
    }));
  }

  /** Approval decision audit for a run. */
  approvalAudit(runId: string): readonly ApprovalAuditEntry[] {
    const rows = this.db
      .prepare(`SELECT id, action_id, decision, created_at, decided_at, risk FROM approvals WHERE run_id = ? ORDER BY created_at`)
      .all(runId) as Record<string, unknown>[];
    return rows.map((row) => ({
      approvalId: String(row.id),
      actionId: String(row.action_id),
      decision: String(row.decision),
      createdAt: String(row.created_at),
      decidedAt: row.decided_at === null || row.decided_at === undefined ? null : String(row.decided_at),
      risk: String(row.risk),
    }));
  }

  /** Summary statistics for a run's event log. */
  runStats(runId: string): RunEventStats {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS n, MIN(recorded_at) AS first_at, MAX(recorded_at) AS last_at FROM run_events WHERE run_id = ?`)
      .get(runId) as { n: number; first_at: string | null; last_at: string | null };
    const top = this.db
      .prepare(`SELECT event_type, COUNT(*) AS n FROM run_events WHERE run_id = ? GROUP BY event_type ORDER BY n DESC LIMIT 8`)
      .all(runId) as { event_type: string; n: number }[];
    const spanSeconds =
      row.first_at !== null && row.last_at !== null
        ? Math.max(0, Math.round((Date.parse(row.last_at) - Date.parse(row.first_at)) / 1000))
        : 0;
    return {
      totalEvents: Number(row.n),
      spanSeconds,
      byTypeTop: top.map((entry) => ({ type: entry.event_type, count: Number(entry.n) })),
    };
  }

  /** Usage totals over a time window (for the metrics view). */
  usageSince(sinceIso: string): { calls: number; inputTokens: number; outputTokens: number } {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS calls, COALESCE(SUM(input_tokens), 0) AS input, COALESCE(SUM(output_tokens), 0) AS output FROM usage_records WHERE created_at >= ?`)
      .get(sinceIso) as { calls: number; input: number; output: number };
    return { calls: Number(row.calls), inputTokens: Number(row.input), outputTokens: Number(row.output) };
  }

  /** Cross-run search over assistant messages for "what did I ask before". */
  messageSearch(needle: string, limit: number): readonly { runId: string; seq: number; text: string }[] {
    const escaped = `%${needle.replace(/[%_]/gu, "")}%`;
    if (escaped === "%%") {
      return [];
    }
    const rows = this.db
      .prepare(
        `SELECT run_id, seq, payload_json FROM run_events WHERE event_type IN ('user.message', 'assistant.message') AND payload_json LIKE ? ORDER BY recorded_at DESC LIMIT ?`,
      )
      .all(escaped, Math.min(limit, 200)) as Record<string, unknown>[];
    return rows.map((row) => {
      const payload = JSON.parse(String(row.payload_json)) as { text?: string };
      return {
        runId: String(row.run_id),
        seq: Number(row.seq),
        text: typeof payload.text === "string" ? payload.text : "",
      };
    });
  }

  private rowToEntry(row: Record<string, unknown>): TimelineEntry {
    return {
      seq: Number(row.seq),
      type: String(row.event_type),
      recordedAt: String(row.recorded_at),
      payloadJson: String(row.payload_json),
    };
  }
}

/** Rebuild cached run_projection rows from the log (maintenance path). */
export function rebuildProjections(db: SqliteDatabase, events: readonly RunEventEnvelope[], runIds: readonly string[]): number {
  let rebuilt = 0;
  const update = db.prepare(
    `UPDATE run_projection SET event_count = ?, last_seq = ?, updated_at = ? WHERE run_id = ?`,
  );
  for (const runId of runIds) {
    const runEvents = events.filter((event) => event.runId === runId);
    if (runEvents.length === 0) {
      continue;
    }
    const last = runEvents[runEvents.length - 1]!;
    update.run(runEvents.length, last.seq, last.recordedAt, runId);
    rebuilt += 1;
  }
  return rebuilt;
}
