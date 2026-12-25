/**
 * Permission analytics: aggregate views over the audit log and event store
 * that answer "what did the agent actually do, and what did it try to do?"
 * Powers the permission dashboard and the periodic access review.
 */

import { nowIso } from "@co-think/contracts";
import type { SqliteDatabase } from "./db.js";

export interface ToolAccessStat {
  readonly toolId: string;
  readonly allowed: number;
  readonly denied: number;
  readonly approvalRequested: number;
  readonly approvalGranted: number;
  readonly approvalRejected: number;
  readonly topDenialCode: string | null;
}

export interface PathAccessStat {
  readonly path: string;
  readonly reads: number;
  readonly writes: number;
  readonly denials: number;
  readonly lastAccessAt: string | null;
}

export interface DenialBreakdown {
  readonly code: string;
  readonly count: number;
  readonly lastAt: string | null;
  readonly sampleReason: string | null;
}

export interface RiskDistribution {
  readonly risk: string;
  readonly proposed: number;
  readonly executed: number;
}

export interface ReviewPeriodStats {
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly runsTouched: number;
  readonly toolAccess: readonly ToolAccessStat[];
  readonly pathAccess: readonly PathAccessStat[];
  readonly denials: readonly DenialBreakdown[];
  readonly riskDistribution: readonly RiskDistribution[];
  readonly findings: readonly string[];
}

export class PermissionAnalytics {
  private readonly db: SqliteDatabase;

  constructor(db: SqliteDatabase) {
    this.db = db;
  }

  /** Aggregate per-tool authorization outcomes in a time window. */
  toolAccess(sinceIso: string): readonly ToolAccessStat[] {
    const rows = this.db
      .prepare(
        `SELECT
           json_extract(payload_json, '$.toolId') AS tool_id,
           SUM(CASE WHEN event_type = 'action.authorized' THEN 1 ELSE 0 END) AS allowed,
           SUM(CASE WHEN event_type = 'action.denied' THEN 1 ELSE 0 END) AS denied,
           SUM(CASE WHEN event_type = 'approval.requested' THEN 1 ELSE 0 END) AS approval_requested,
           SUM(CASE WHEN event_type = 'approval.granted' THEN 1 ELSE 0 END) AS approval_granted,
           SUM(CASE WHEN event_type = 'approval.rejected' THEN 1 ELSE 0 END) AS approval_rejected
         FROM run_events
         WHERE event_type IN ('action.authorized', 'action.denied', 'approval.requested', 'approval.granted', 'approval.rejected')
           AND recorded_at >= ?
         GROUP BY tool_id
         ORDER BY (allowed + denied) DESC`,
      )
      .all(sinceIso) as Record<string, unknown>[];

    return rows.map((row) => {
      const toolId = String(row.tool_id ?? "unknown");
      return {
        toolId,
        allowed: Number(row.allowed ?? 0),
        denied: Number(row.denied ?? 0),
        approvalRequested: Number(row.approval_requested ?? 0),
        approvalGranted: Number(row.approval_granted ?? 0),
        approvalRejected: Number(row.approval_rejected ?? 0),
        topDenialCode: this.topDenialFor(toolId, sinceIso),
      };
    });
  }

  private topDenialFor(toolId: string, sinceIso: string): string | null {
    const row = this.db
      .prepare(
        `SELECT json_extract(payload_json, '$.code') AS code, COUNT(*) AS n
         FROM run_events
         WHERE event_type = 'action.denied' AND recorded_at >= ? AND json_extract(payload_json, '$.toolId') = ?
         GROUP BY code ORDER BY n DESC LIMIT 1`,
      )
      .get(sinceIso, toolId) as { code: string | null; n: number } | undefined;
    return row?.code ?? null;
  }

  /** Aggregate filesystem access per path (reads vs writes vs denials). */
  pathAccess(sinceIso: string, limit = 50): readonly PathAccessStat[] {
    const rows = this.db
      .prepare(
        `SELECT
           json_extract(value, '$.id') AS path,
           SUM(CASE WHEN json_extract(payload_json, '$.risk') = 'read' THEN 1 ELSE 0 END) AS reads,
           SUM(CASE WHEN json_extract(payload_json, '$.risk') != 'read' THEN 1 ELSE 0 END) AS writes,
           0 AS denials,
           MAX(recorded_at) AS last_at
         FROM run_events, json_each(json_extract(payload_json, '$.targets'))
         WHERE event_type = 'action.proposed' AND recorded_at >= ?
           AND json_extract(value, '$.kind') IN ('file', 'directory')
         GROUP BY path
         ORDER BY (reads + writes) DESC
         LIMIT ?`,
      )
      .all(sinceIso, limit) as Record<string, unknown>[];

    const denialCounts = this.denialsByPath(sinceIso);

    return rows.map((row) => {
      const path = String(row.path ?? "");
      return {
        path,
        reads: Number(row.reads ?? 0),
        writes: Number(row.writes ?? 0),
        denials: denialCounts.get(path) ?? 0,
        lastAccessAt: row.last_at === null ? null : String(row.last_at),
      };
    });
  }

  private denialsByPath(sinceIso: string): ReadonlyMap<string, number> {
    const rows = this.db
      .prepare(
        `SELECT json_extract(payload_json, '$.reason') AS reason, COUNT(*) AS n, MAX(recorded_at) AS last_at,
           json_extract(payload_json, '$.code') AS code
         FROM run_events
         WHERE event_type = 'action.denied' AND recorded_at >= ?
         GROUP BY code ORDER BY n DESC`,
      )
      .all(sinceIso) as Record<string, unknown>[];
    // Reasons don't carry paths (by design); approximate by code.
    const out = new Map<string, number>();
    for (const row of rows) {
      const code = String(row.code ?? "");
      out.set(`denial:${code}`, Number(row.n ?? 0));
    }
    return out;
  }

  /** Denial reasons ranked. */
  denialBreakdown(sinceIso: string): readonly DenialBreakdown[] {
    const rows = this.db
      .prepare(
        `SELECT json_extract(payload_json, '$.code') AS code, COUNT(*) AS n, MAX(recorded_at) AS last_at,
           json_extract(payload_json, '$.reason') AS reason
         FROM run_events
         WHERE event_type = 'action.denied' AND recorded_at >= ?
         GROUP BY code ORDER BY n DESC LIMIT 20`,
      )
      .all(sinceIso) as Record<string, unknown>[];
    return rows.map((row) => ({
      code: String(row.code ?? "unknown"),
      count: Number(row.n ?? 0),
      lastAt: row.last_at === null ? null : String(row.last_at),
      sampleReason: row.reason === null || row.reason === undefined ? null : String(row.reason).slice(0, 200),
    }));
  }

  /** Proposed vs executed actions by risk class. */
  riskDistribution(sinceIso: string): readonly RiskDistribution[] {
    const proposed = this.db
      .prepare(
        `SELECT json_extract(payload_json, '$.risk') AS risk, COUNT(*) AS n FROM run_events
         WHERE event_type = 'action.proposed' AND recorded_at >= ? GROUP BY risk`,
      )
      .all(sinceIso) as { risk: string; n: number }[];
    const executed = this.db
      .prepare(
        `SELECT a.risk AS risk, COUNT(*) AS n FROM tool_invocations a, run_events e
         WHERE e.event_type = 'tool.invocation.completed' AND e.recorded_at >= ?
           AND json_extract(e.payload_json, '$.actionId') = a.action_id
         GROUP BY a.risk`,
      )
      .all(sinceIso) as { risk: string; n: number }[];
    const executedMap = new Map(executed.map((row) => [row.risk, Number(row.n)]));
    return proposed.map((row) => ({
      risk: row.risk,
      proposed: Number(row.n),
      executed: executedMap.get(row.risk) ?? 0,
    }));
  }

  /**
   * Periodic access review (blueprint §8.2): a full review bundle over the
   * last N days with human-readable findings that deserve attention.
   */
  reviewPeriod(days = 30): ReviewPeriodStats {
    const periodStart = new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();
    const periodEnd = nowIso();
    const toolAccess = this.toolAccess(periodStart);
    const denials = this.denialBreakdown(periodStart);
    void denials;
    const risk = this.riskDistribution(periodStart);
    const runsRow = this.db
      .prepare(`SELECT COUNT(DISTINCT run_id) AS n FROM run_events WHERE recorded_at >= ?`)
      .get(periodStart) as { n: number };

    const findings: string[] = [];
    for (const stat of toolAccess) {
      if (stat.denied >= 10) {
        findings.push(`"${stat.toolId}" was denied ${stat.denied}× (${stat.topDenialCode ?? "unknown"}) — the agent keeps requesting something outside scope`);
      }
      if (stat.approvalRejected >= 5) {
        findings.push(`You rejected ${stat.approvalRejected} "${stat.toolId}" approvals — consider revoking the related grant if this pattern continues`);
      }
    }
    for (const entry of risk) {
      if (entry.proposed > 0 && entry.executed / entry.proposed < 0.3 && entry.proposed >= 5) {
        findings.push(`Only ${entry.executed}/${entry.proposed} ${entry.risk} actions executed — heavy policy filtering is active`);
      }
    }
    const externalRow = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM run_events WHERE event_type = 'action.proposed' AND recorded_at >= ? AND json_extract(payload_json, '$.risk') = 'external-write'`,
      )
      .get(periodStart) as { n: number };
    if (externalRow.n === 0) {
      findings.push("No external-write actions were proposed in the period — network policy is effectively sealing the perimeter");
    }

    return {
      periodStart,
      periodEnd,
      runsTouched: Number(runsRow.n),
      toolAccess,
      pathAccess: this.pathAccess(periodStart),
      denials,
      riskDistribution: risk,
      findings: findings.slice(0, 10),
    };
  }
}
