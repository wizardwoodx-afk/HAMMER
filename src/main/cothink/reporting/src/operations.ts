/**
 * Operational reporting.
 *
 * The report is computed from stored records, never from in-memory counters,
 * so it survives restarts and can be audited. Every number maps to a table.
 */

import type { OperationalReport } from "@co-think/contracts";
import type { SqliteDatabase } from "@co-think/storage";

export interface ReportPeriod {
  readonly start: string;
  readonly end: string;
}

export class OperationalReportBuilder {
  constructor(private readonly db: SqliteDatabase) {}

  build(period: ReportPeriod): OperationalReport {
    const start = period.start;
    const end = period.end;
    const runCounts = this.single(
      `SELECT
         SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed,
         SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
       FROM runs WHERE updated_at >= ? AND updated_at <= ?`,
      start,
      end,
    );
    const active = this.single(
      `SELECT COUNT(*) AS n FROM runs WHERE status NOT IN ('completed','failed','cancelled','partial','blocked')`,
    );
    const actionCounts = this.single(
      `SELECT
         SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END) AS succeeded,
         SUM(CASE WHEN status = 'denied' OR status = 'rejected' THEN 1 ELSE 0 END) AS denied
       FROM action_intents WHERE proposed_at >= ? AND proposed_at <= ?`,
      start,
      end,
    );
    const approvals = this.single(
      `SELECT
         COUNT(*) AS requested,
         SUM(CASE WHEN decision = 'granted' THEN 1 ELSE 0 END) AS granted
       FROM approvals WHERE created_at >= ? AND created_at <= ?`,
      start,
      end,
    );
    const artifacts = this.single(
      `SELECT COUNT(*) AS n FROM artifacts WHERE created_at >= ? AND created_at <= ?`,
      start,
      end,
    );
    const goals = this.single(
      `SELECT COUNT(*) AS n FROM goals WHERE last_touched_at IS NOT NULL AND last_touched_at >= ? AND last_touched_at <= ?`,
      start,
      end,
    );
    const commitments = this.single(
      `SELECT
         SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) AS kept,
         SUM(CASE WHEN status = 'missed' THEN 1 ELSE 0 END) AS missed
       FROM commitments WHERE updated_at >= ? AND updated_at <= ?`,
      start,
      end,
    );
    const attention = this.single(
      `SELECT
         SUM(CASE WHEN decision = 'surface' THEN 1 ELSE 0 END) AS surfaced,
         (SELECT COUNT(*) FROM opportunities WHERE status = 'dismissed' AND decided_at >= ? AND decided_at <= ?) AS dismissed
       FROM attention_decisions WHERE decided_at >= ? AND decided_at <= ?`,
      start,
      end,
      start,
      end,
    );
    const claims = this.single(
      `SELECT COUNT(*) AS n FROM context_claims WHERE created_at >= ? AND created_at <= ?`,
      start,
      end,
    );
    const byDay = this.byDay(start, end);

    return {
      periodStart: start,
      periodEnd: end,
      runsCompleted: runCounts("completed"),
      runsFailed: runCounts("failed"),
      runsActive: active("n"),
      actionsExecuted: actionCounts("succeeded"),
      actionsDenied: actionCounts("denied"),
      approvalsRequested: approvals("requested"),
      approvalsGranted: approvals("granted"),
      artifactsCreated: artifacts("n"),
      goalsAdvanced: goals("n"),
      commitmentsKept: commitments("kept"),
      commitmentsMissed: commitments("missed"),
      attentionSurfaced: attention("surfaced"),
      attentionDismissed: attention("dismissed"),
      knowledgeAdded: claims("n"),
      byDay,
    };
  }

  private single(sql: string, ...params: readonly (string | number)[]): (key: string) => number {
    const row = this.db.prepare(sql).get(...params) as Record<string, unknown> | undefined;
    return (key) => Number(row?.[key] ?? 0);
  }

  private byDay(start: string, end: string): OperationalReport["byDay"] {
    const rows = this.db
      .prepare(
        `SELECT day,
           SUM(runs) AS runs,
           SUM(actions) AS actions,
           SUM(artifacts) AS artifacts
         FROM (
           SELECT substr(updated_at, 1, 10) AS day, COUNT(*) AS runs, 0 AS actions, 0 AS artifacts
             FROM runs WHERE updated_at >= ? AND updated_at <= ? GROUP BY day
           UNION ALL
           SELECT substr(proposed_at, 1, 10) AS day, 0 AS runs, COUNT(*) AS actions, 0 AS artifacts
             FROM action_intents WHERE proposed_at >= ? AND proposed_at <= ? GROUP BY day
           UNION ALL
           SELECT substr(created_at, 1, 10) AS day, 0 AS runs, 0 AS actions, COUNT(*) AS artifacts
             FROM artifacts WHERE created_at >= ? AND created_at <= ? GROUP BY day
         )
         GROUP BY day ORDER BY day ASC`,
      )
      .all(start, end, start, end, start, end) as { day: string; runs: number; actions: number; artifacts: number }[];
    return rows.map((row) => ({
      day: row.day,
      runs: Number(row.runs),
      actions: Number(row.actions),
      artifacts: Number(row.artifacts),
    }));
  }
}

export function isoDay(iso: string): string {
  return iso.slice(0, 10);
}

export function periodAround(iso: string, days: number): ReportPeriod {
  const center = Date.parse(iso);
  const span = Math.max(1, days) * 86_400_000;
  return {
    start: new Date(center - span).toISOString(),
    end: iso,
  };
}
