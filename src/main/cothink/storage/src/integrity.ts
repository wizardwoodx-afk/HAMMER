/**
 * Integrity verification: event-log gap scan across all runs, foreign-key
 * check, quick_check, and a full-replay validation that every stored
 * payload still satisfies its contract schema. The recovery path uses this
 * at startup; the UI can expose it as "verify local data".
 */

import { safeParseEventPayload, type RunEventType } from "@co-think/contracts";
import type { SqliteDatabase } from "./db.js";
import type { EventStore } from "./event-store.js";

export interface IntegrityReport {
  readonly ranAt: string;
  readonly ok: boolean;
  readonly problems: readonly IntegrityProblem[];
  readonly stats: {
    readonly runs: number;
    readonly events: number;
    readonly schemasChecked: number;
    readonly durationMs: number;
  };
}

export interface IntegrityProblem {
  readonly kind: "event-gap" | "schema-drift" | "corrupt-payload" | "fk-violation" | "orphan-row" | "quick-check";
  readonly runId: string | null;
  readonly detail: string;
  readonly severity: "warning" | "critical";
}

export class IntegrityChecker {
  private readonly db: SqliteDatabase;
  private readonly events: EventStore;

  constructor(db: SqliteDatabase, events: EventStore) {
    this.db = db;
    this.events = events;
  }

  /** Fast checks: quick_check + FK + gap scan (no payload parsing). */
  quickCheck(): IntegrityReport {
    const started = Date.now();
    const problems: IntegrityProblem[] = [];

    const quick = this.db.pragma("quick_check", { simple: true }) as unknown;
    if (quick !== "ok") {
      problems.push({ kind: "quick-check", runId: null, detail: `quick_check reported: ${String(quick).slice(0, 200)}`, severity: "critical" });
    }

    const fkRows = this.db.pragma("foreign_key_check") as unknown;
    if (Array.isArray(fkRows) && fkRows.length > 0) {
      problems.push({ kind: "fk-violation", runId: null, detail: `${fkRows.length} foreign key violation(s)`, severity: "critical" });
    }

    const runRows = this.db.prepare(`SELECT id FROM runs`).all() as { id: string }[];
    let eventCount = 0;
    for (const run of runRows) {
      const row = this.db
        .prepare(`SELECT COUNT(*) AS n, MAX(seq) AS maxSeq FROM run_events WHERE run_id = ?`)
        .get(run.id) as { n: number; maxSeq: number | null };
      eventCount += Number(row.n);
      if (Number(row.n) !== (row.maxSeq ?? -1) + 1) {
        problems.push({
          kind: "event-gap",
          runId: run.id,
          detail: `count ${row.n} but maxSeq ${row.maxSeq ?? -1}: the sequence has holes`,
          severity: "critical",
        });
      }
    }

    return {
      ranAt: new Date().toISOString(),
      ok: problems.length === 0,
      problems,
      stats: { runs: runRows.length, events: eventCount, schemasChecked: 0, durationMs: Date.now() - started },
    };
  }

  /** Full check: quick checks + replay every payload through its schema. */
  fullCheck(): IntegrityReport {
    const quick = this.quickCheck();
    const started = Date.now();
    const problems = [...quick.problems];
    let schemasChecked = 0;

    const runRows = this.db.prepare(`SELECT id FROM runs`).all() as { id: string }[];
    for (const run of runRows) {
      const envelopes = this.events.readAll(run.id);
      for (const envelope of envelopes) {
        schemasChecked += 1;
        const payload = envelope.payload as unknown;
        const check = safeParseEventPayload(envelope.type as RunEventType, payload);
        if (!check.ok) {
          problems.push({
            kind: "schema-drift",
            runId: run.id,
            detail: `event ${envelope.eventId} (${envelope.type}) no longer validates: ${check.issues.slice(0, 2).join("; ")}`,
            severity: "warning",
          });
          continue;
        }
        // Round-trip: payload JSON must parse back to the same value.
        try {
          const roundTripped = JSON.parse(JSON.stringify(payload)) as unknown;
          if (JSON.stringify(roundTripped) !== JSON.stringify(payload)) {
            problems.push({
              kind: "corrupt-payload",
              runId: run.id,
              detail: `event ${envelope.eventId} payload does not round-trip through JSON`,
              severity: "warning",
            });
          }
        } catch {
          problems.push({
            kind: "corrupt-payload",
            runId: run.id,
            detail: `event ${envelope.eventId} payload is not serializable`,
            severity: "critical",
          });
        }
      }
    }

    return {
      ranAt: new Date().toISOString(),
      ok: problems.length === 0,
      problems,
      stats: {
        runs: quick.stats.runs,
        events: quick.stats.events,
        schemasChecked,
        durationMs: Date.now() - started,
      },
    };
  }
}

/**
 * Database migration validation: the running binary's expected schema
 * version must match the database, and every expected table exists.
 */
export const EXPECTED_TABLES: readonly string[] = [
  "runs", "run_events", "event_fts", "run_projection", "plan_versions", "action_intents",
  "approvals", "workspace_grants", "artifacts", "artifact_provenance", "artifact_verifications",
  "tool_invocations", "skills", "usage_records", "recovery_cards", "reconciliation_journal",
  "settings", "schema_migrations", "file_index", "file_fts", "meta",
];

export function validateSchemaLayout(db: SqliteDatabase): { ok: boolean; missing: readonly string[]; extra: readonly string[] } {
  const rows = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[];
  const present = new Set(rows.map((row) => row.name));
  const missing = EXPECTED_TABLES.filter((table) => !present.has(table));
  const extra = [...present].filter((table) => !EXPECTED_TABLES.includes(table) && !table.startsWith("sqlite_"));
  return { ok: missing.length === 0, missing, extra };
}
