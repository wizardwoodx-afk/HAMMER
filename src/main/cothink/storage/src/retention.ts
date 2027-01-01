/**
 * Retention service (blueprint §16.4): time/count-based run pruning with
 * per-run deletion reports, log trimming, and vacuum scheduling. Runs that
 * are still active are never pruned. Capsule-derived imports follow the
 * same policy as normal runs.
 */

import { isActiveRunStatus, type DeletionReport, type RetentionPolicy, type RetentionSweepReport } from "@co-think/contracts";
import { DEFAULT_RETENTION } from "@co-think/contracts";
import type { SqliteDatabase } from "./db.js";

export interface PruneOptions {
  /** Dry-run: compute what would be deleted without deleting. */
  readonly dryRun: boolean;
  /** Force deletion even of runs newer than policy (used by explicit user action). */
  readonly forceRunIds?: readonly string[];
}

export class RetentionService {
  private readonly db: SqliteDatabase;
  private policy: RetentionPolicy;

  constructor(db: SqliteDatabase, policy: RetentionPolicy = DEFAULT_RETENTION) {
    this.db = db;
    this.policy = policy;
  }

  setPolicy(policy: RetentionPolicy): void {
    this.policy = policy;
  }

  currentPolicy(): RetentionPolicy {
    return this.policy;
  }

  /**
   * Sweep old runs per policy. Active runs are always kept. Returns a
   * report; with dryRun the database is untouched.
   */
  sweep(options: PruneOptions = { dryRun: false }): RetentionSweepReport {
    const at = new Date().toISOString();
    const cutoff = new Date(Date.now() - this.policy.keepDays * 24 * 3600 * 1000).toISOString();

    const rows = this.db
      .prepare(`SELECT id, updated_at, status FROM runs ORDER BY updated_at ASC`)
      .all() as { id: string; updated_at: string; status: string }[];

    const candidates: string[] = [];
    for (const row of rows) {
      if (isActiveRunStatus(row.status as never)) {
        continue;
      }
      if (options.forceRunIds?.includes(row.id)) {
        candidates.push(row.id);
        continue;
      }
      if (row.updated_at < cutoff) {
        candidates.push(row.id);
      }
    }

    // Count-based pruning: keep at most maxRuns of the NEWEST runs.
    if (rows.length > this.policy.maxRuns) {
      const excess = rows.length - this.policy.maxRuns;
      const byAge = [...rows].sort((a, b) => a.updated_at.localeCompare(b.updated_at));
      for (const row of byAge) {
        if (candidates.length >= excess + candidates.length - candidates.length + excess && candidates.filter((id) => !candidates.includes(id)).length >= excess) {
          break;
        }
        if (!isActiveRunStatus(row.status as never) && !candidates.includes(row.id)) {
          candidates.push(row.id);
        }
        if (candidates.length >= excess) {
          break;
        }
      }
    }

    if (options.dryRun) {
      return { deletedRuns: candidates, deletedEvents: 0, remainingRuns: rows.length, at };
    }

    let deletedEvents = 0;
    const actuallyDeleted: string[] = [];
    for (const runId of candidates) {
      const report = this.deleteRun(runId);
      if (report !== null) {
        actuallyDeleted.push(runId);
        deletedEvents += report.deletedEvents;
      }
    }
    return { deletedRuns: actuallyDeleted, deletedEvents, remainingRuns: rows.length - actuallyDeleted.length, at };
  }

  /** Delete one run and all its rows. Returns null when the run is active. */
  deleteRun(runId: string): DeletionReport | null {
    const run = this.db.prepare(`SELECT status FROM runs WHERE id = ?`).get(runId) as { status: string } | undefined;
    if (run === undefined) {
      return null;
    }
    if (isActiveRunStatus(run.status as never)) {
      return null;
    }
    const at = new Date().toISOString();
    const count = (sql: string): number => {
      const row = this.db.prepare(sql).get(runId) as { n: number };
      return Number(row.n);
    };
    const report: DeletionReport = {
      runId,
      deletedEvents: count(`SELECT COUNT(*) AS n FROM run_events WHERE run_id = ?`),
      deletedArtifacts: count(`SELECT COUNT(*) AS n FROM artifacts WHERE run_id = ?`),
      deletedActions: count(`SELECT COUNT(*) AS n FROM action_intents WHERE run_id = ?`),
      deletedApprovals: count(`SELECT COUNT(*) AS n FROM approvals WHERE run_id = ?`),
      deletedUsageRecords: count(`SELECT COUNT(*) AS n FROM usage_records WHERE run_id = ?`),
      at,
    };
    this.db.transactionImmediate(() => {
      // The FTS index is managed by the event store, not by triggers: delete
      // its rows with the events or the index keeps stale entries forever.
      const eventRowids = this.db.prepare(`SELECT rowid FROM run_events WHERE run_id = ?`).all(runId) as { rowid: number }[];
      const deleteFtsRow = this.db.prepare(`DELETE FROM event_fts WHERE rowid = ?`);
      for (const row of eventRowids) {
        deleteFtsRow.run(Number(row.rowid));
      }
      this.db.prepare(`DELETE FROM run_events WHERE run_id = ?`).run(runId);
      this.db.prepare(`DELETE FROM run_projection WHERE run_id = ?`).run(runId);
      this.db.prepare(`DELETE FROM plan_versions WHERE run_id = ?`).run(runId);
      this.db.prepare(`DELETE FROM action_intents WHERE run_id = ?`).run(runId);
      this.db.prepare(`DELETE FROM approvals WHERE run_id = ?`).run(runId);
      this.db.prepare(`DELETE FROM artifact_provenance WHERE run_id = ?`).run(runId);
      // Verification rows reference the artifacts; they must go first.
      this.db
        .prepare(`DELETE FROM artifact_verifications WHERE artifact_id IN (SELECT id FROM artifacts WHERE run_id = ?)`)
        .run(runId);
      this.db.prepare(`DELETE FROM artifacts WHERE run_id = ?`).run(runId);
      this.db.prepare(`DELETE FROM tool_invocations WHERE run_id = ?`).run(runId);
      this.db.prepare(`DELETE FROM usage_records WHERE run_id = ?`).run(runId);
      this.db.prepare(`DELETE FROM recovery_cards WHERE run_id = ?`).run(runId);
      this.db.prepare(`DELETE FROM reconciliation_journal WHERE run_id = ?`).run(runId);
      this.db.prepare(`DELETE FROM runs WHERE id = ?`).run(runId);
    });
    return report;
  }

  /** Trim metric events older than the log retention window. */
  trimMetrics(keepDays: number): number {
    const cutoff = new Date(Date.now() - keepDays * 24 * 3600 * 1000).toISOString();
    const result = this.db.prepare(`DELETE FROM metric_events WHERE at < ?`).run(cutoff);
    return Number(result.changes);
  }

  /** Reclaim space after large sweeps (run rarely; locks the file). */
  vacuum(): void {
    this.db.exec(`VACUUM`);
  }

  /** Statistics for the settings view. */
  stats(): { runs: number; events: number; oldestRun: string | null; newestRun: string | null } {
    const runsRow = this.db.prepare(`SELECT COUNT(*) AS n FROM runs`).get() as { n: number };
    const eventsRow = this.db.prepare(`SELECT COUNT(*) AS n FROM run_events`).get() as { n: number };
    const oldest = this.db.prepare(`SELECT MIN(updated_at) AS oldest FROM runs`).get() as { oldest: string | null };
    const newest = this.db.prepare(`SELECT MAX(updated_at) AS newest FROM runs`).get() as { newest: string | null };
    return {
      runs: Number(runsRow.n),
      events: Number(eventsRow.n),
      oldestRun: oldest.oldest ?? null,
      newestRun: newest.newest ?? null,
    };
  }
}
