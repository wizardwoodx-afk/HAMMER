/**
 * Durable, append-only run event store (blueprint §6.4, CW-004).
 *
 * Appends are transactional with the run projection update; seq numbers are
 * gap-free per run. Replays validate every payload against the contract
 * schemas and fail loudly on gaps or corruption.
 */

import {
  CURRENT_EVENT_SCHEMA_VERSION,
  newRunEventId,
  nowIso,
  parseEventPayload,
  safeParseEventPayload,
  type IsoTimestamp,
  type RunEventType,
  type RunEventEnvelope,
  type EventPayloadOf,
  type AnyEventPayload,
} from "@co-think/contracts";
import { StorageError, type SqliteDatabase } from "./db.js";
import { eventSearchableText, createFts, type EventFts } from "./fts.js";

export interface AppendEventOptions {
  readonly redactionVersion?: number;
  readonly skipProjectionStatusUpdate?: boolean;
  readonly searchableText?: string;
}

export interface EventStore {
  append<T extends RunEventType>(
    runId: string,
    type: T,
    payload: EventPayloadOf<T>,
    at: string,
    options?: AppendEventOptions,
  ): RunEventEnvelope<T>;
  appendUnsafe(runId: string, type: RunEventType, payload: unknown, at: string, options?: AppendEventOptions): RunEventEnvelope;
  read(runId: string, afterSeq: number, limit: number): readonly RunEventEnvelope[];
  readRange(runId: string, fromSeq: number, toSeq: number): readonly RunEventEnvelope[];
  readAll(runId: string): readonly RunEventEnvelope[];
  latestSeq(runId: string): number;
  countByType(runId: string, type: RunEventType): number;
  searchEvents(query: string, limit: number): readonly { readonly event: RunEventEnvelope; readonly score: number }[];
  deleteRunEvents(runId: string): number;
  totalEventCount(): number;
}

interface EventRow {
  run_id: string;
  seq: number;
  event_id: string;
  event_type: string;
  schema_version: number;
  recorded_at: string;
  payload_json: string;
  rowid: number;
}

export class SqliteEventStore implements EventStore {
  private readonly db: SqliteDatabase;
  private readonly fts: EventFts;
  private readonly validateOnRead: boolean;

  constructor(db: SqliteDatabase, options: { validateOnRead?: boolean } = {}) {
    this.db = db;
    this.fts = createFts(db, "event_fts");
    this.validateOnRead = options.validateOnRead ?? true;
  }

  append<T extends RunEventType>(
    runId: string,
    type: T,
    payload: EventPayloadOf<T>,
    at: IsoTimestamp,
    options: AppendEventOptions = {},
  ): RunEventEnvelope<T> {
    return this.appendUnsafe(runId, type, payload, at, options) as RunEventEnvelope<T>;
  }

  appendUnsafe(
    runId: string,
    type: RunEventType,
    payload: unknown,
    at: string,
    options: AppendEventOptions = {},
  ): RunEventEnvelope {
    const check = safeParseEventPayload(type, payload);
    if (!check.ok) {
      throw new StorageError(
        "storage/serialization-failed",
        `event payload rejected for ${type}: ${check.issues.join("; ")}`,
      );
    }
    return this.db.transactionImmediate(() => {
      const runExists = this.db.prepare(`SELECT id FROM runs WHERE id = ?`).get(runId);
      if (runExists === undefined) {
        throw new StorageError("storage/constraint-violation", `unknown run ${runId.slice(0, 8)}`);
      }
      const maxRow = this.db.prepare(`SELECT MAX(seq) AS maxSeq FROM run_events WHERE run_id = ?`).get(runId) as
        | { maxSeq: number | null }
        | undefined;
      const nextSeq = (maxRow?.maxSeq ?? -1) + 1;
      const eventId = newRunEventId();
      const payloadJson = JSON.stringify(check.value);
      const insert = this.db.prepare(
        `INSERT INTO run_events (run_id, seq, event_id, event_type, schema_version, recorded_at, payload_json, redaction_version)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const result = insert.run(
        runId,
        nextSeq,
        eventId,
        type,
        CURRENT_EVENT_SCHEMA_VERSION,
        at,
        payloadJson,
        options.redactionVersion ?? 1,
      );
      const rowid = Number(result.lastInsertRowid);
      const searchable = options.searchableText ?? eventSearchableText({ eventType: type, recordedAt: at, payloadText: payloadJson });
      this.fts.index(rowid, searchable);
      this.updateProjection(runId, nextSeq, at, options.skipProjectionStatusUpdate === true);
      return {
        eventId,
        runId,
        seq: nextSeq,
        type,
        schemaVersion: CURRENT_EVENT_SCHEMA_VERSION,
        recordedAt: at,
        payload: check.value as AnyEventPayload,
      } as RunEventEnvelope;
    });
  }

  private updateProjection(runId: string, lastSeq: number, at: string, skipStatus: boolean): void {
    const existing = this.db.prepare(`SELECT run_id FROM run_projection WHERE run_id = ?`).get(runId);
    if (existing === undefined) {
      const statusRow = this.db.prepare(`SELECT status FROM runs WHERE id = ?`).get(runId) as { status: string } | undefined;
      this.db
        .prepare(
          `INSERT INTO run_projection (run_id, status, event_count, last_seq, step_counts_json, updated_at) VALUES (?, ?, 1, ?, '{}', ?)`,
        )
        .run(runId, statusRow?.status ?? "created", lastSeq, at);
      return;
    }
    if (skipStatus) {
      this.db
        .prepare(`UPDATE run_projection SET event_count = event_count + 1, last_seq = ?, updated_at = ? WHERE run_id = ?`)
        .run(lastSeq, at, runId);
    } else {
      const statusRow = this.db.prepare(`SELECT status FROM runs WHERE id = ?`).get(runId) as { status: string } | undefined;
      this.db
        .prepare(`UPDATE run_projection SET status = ?, event_count = event_count + 1, last_seq = ?, updated_at = ? WHERE run_id = ?`)
        .run(statusRow?.status ?? "created", lastSeq, at, runId);
    }
  }

  read(runId: string, afterSeq: number, limit: number): readonly RunEventEnvelope[] {
    const rows = this.db
      .prepare(
        `SELECT rowid, run_id, seq, event_id, event_type, schema_version, recorded_at, payload_json
         FROM run_events WHERE run_id = ? AND seq > ? ORDER BY seq LIMIT ?`,
      )
      .all(runId, afterSeq, limit) as EventRow[];
    return rows.map((row) => this.rowToEnvelope(row));
  }

  readRange(runId: string, fromSeq: number, toSeq: number): readonly RunEventEnvelope[] {
    const rows = this.db
      .prepare(
        `SELECT rowid, run_id, seq, event_id, event_type, schema_version, recorded_at, payload_json
         FROM run_events WHERE run_id = ? AND seq >= ? AND seq <= ? ORDER BY seq`,
      )
      .all(runId, fromSeq, toSeq) as EventRow[];
    return rows.map((row) => this.rowToEnvelope(row));
  }

  readAll(runId: string): readonly RunEventEnvelope[] {
    const rows = this.db
      .prepare(
        `SELECT rowid, run_id, seq, event_id, event_type, schema_version, recorded_at, payload_json
         FROM run_events WHERE run_id = ? ORDER BY seq`,
      )
      .all(runId) as EventRow[];
    return rows.map((row) => this.rowToEnvelope(row));
  }

  latestSeq(runId: string): number {
    const row = this.db.prepare(`SELECT MAX(seq) AS maxSeq FROM run_events WHERE run_id = ?`).get(runId) as
      | { maxSeq: number | null }
      | undefined;
    return row?.maxSeq ?? -1;
  }

  countByType(runId: string, type: RunEventType): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS n FROM run_events WHERE run_id = ? AND event_type = ?`)
      .get(runId, type) as { n: number };
    return Number(row.n);
  }

  searchEvents(query: string, limit: number): readonly { readonly event: RunEventEnvelope; readonly score: number }[] {
    const hits = this.fts.search(query, limit);
    const results: { event: RunEventEnvelope; score: number }[] = [];
    for (const hit of hits) {
      const row = this.db
        .prepare(
          `SELECT run_id, seq, event_id, event_type, schema_version, recorded_at, payload_json
           FROM run_events WHERE rowid = ?`,
        )
        .get(hit.rowid) as EventRow | undefined;
      if (row === undefined) {
        continue;
      }
      results.push({ event: this.rowToEnvelope(row), score: hit.score });
    }
    return results;
  }

  deleteRunEvents(runId: string): number {
    return this.db.transactionImmediate(() => {
      const rows = this.db
        .prepare(`SELECT rowid FROM run_events WHERE run_id = ?`)
        .all(runId) as { rowid: number }[];
      this.fts.removeAllForRows(rows.map((row) => Number(row.rowid)));
      const result = this.db.prepare(`DELETE FROM run_events WHERE run_id = ?`).run(runId);
      this.db.prepare(`DELETE FROM run_projection WHERE run_id = ?`).run(runId);
      return Number(result.changes);
    });
  }

  totalEventCount(): number {
    const row = this.db.prepare(`SELECT COUNT(*) AS n FROM run_events`).get() as { n: number };
    return Number(row.n);
  }

  /** Verify seq continuity for a run; used by startup reconciliation. */
  assertNoGaps(runId: string): void {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS n, MAX(seq) AS maxSeq FROM run_events WHERE run_id = ?`)
      .get(runId) as { n: number; maxSeq: number | null };
    const count = Number(row.n);
    const maxSeq = row.maxSeq ?? -1;
    if (count !== maxSeq + 1) {
      throw new StorageError(
        "storage/event-gap",
        `event gap for run ${runId.slice(0, 8)}: count=${count} maxSeq=${maxSeq}`,
      );
    }
  }

  private rowToEnvelope(row: EventRow): RunEventEnvelope {
    const type = row.event_type as RunEventType;
    let payload: unknown;
    try {
      payload = JSON.parse(row.payload_json);
    } catch (error) {
      throw new StorageError("storage/serialization-failed", `corrupt payload for event ${row.event_id}`);
    }
    if (this.validateOnRead) {
      const check = safeParseEventPayload(type, payload);
      if (!check.ok) {
        throw new StorageError(
          "storage/serialization-failed",
          `stored payload failed schema for ${type} (${row.event_id}): ${check.issues.join("; ")}`,
        );
      }
      payload = check.value;
    }
    return {
      eventId: row.event_id,
      runId: row.run_id,
      seq: Number(row.seq),
      type,
      schemaVersion: Number(row.schema_version),
      recordedAt: row.recorded_at,
      payload: payload as AnyEventPayload,
    };
  }
}

export interface ProjectionSnapshot {
  readonly runId: string;
  readonly status: string;
  readonly eventCount: number;
  readonly lastSeq: number;
  readonly stepCounts: { total: number; verified: number; failed: number };
  readonly updatedAt: string;
}

export function readProjection(db: SqliteDatabase, runId: string): ProjectionSnapshot | null {
  const row = db
    .prepare(`SELECT run_id, status, event_count, last_seq, step_counts_json, updated_at FROM run_projection WHERE run_id = ?`)
    .get(runId) as Record<string, unknown> | undefined;
  if (row === undefined) {
    return null;
  }
  let stepCounts: { total: number; verified: number; failed: number } = { total: 0, verified: 0, failed: 0 };
  try {
    const parsed: unknown = JSON.parse(String(row.step_counts_json));
    if (parsed !== null && typeof parsed === "object") {
      const candidate = parsed as Record<string, unknown>;
      stepCounts = {
        total: Number(candidate.total ?? 0),
        verified: Number(candidate.verified ?? 0),
        failed: Number(candidate.failed ?? 0),
      };
    }
  } catch {
    // default zeroed counts on corrupt projection data
  }
  return {
    runId: String(row.run_id),
    status: String(row.status),
    eventCount: Number(row.event_count),
    lastSeq: Number(row.last_seq),
    stepCounts,
    updatedAt: String(row.updated_at),
  };
}

/** Recompute a projection from the event log (repair path). */
export function recomputeProjection(store: EventStore, runId: string): ProjectionSnapshot {
  const events = store.readAll(runId);
  const verifiedSteps = new Set<string>();
  const failedSteps = new Set<string>();
  for (const event of events) {
    if (event.type === "step.status") {
      const payload = parseEventPayload("step.status", event.payload);
      if (payload.to === "verified") {
        verifiedSteps.add(payload.stepId);
        failedSteps.delete(payload.stepId);
      } else if (payload.to === "failed") {
        failedSteps.add(payload.stepId);
        verifiedSteps.delete(payload.stepId);
      }
    }
  }
  const lastSeq = events.length > 0 ? events[events.length - 1]!.seq : -1;
  const statusRow = storeStatusOf(events);
  return {
    runId,
    status: statusRow,
    eventCount: events.length,
    lastSeq,
    stepCounts: { total: verifiedSteps.size + failedSteps.size, verified: verifiedSteps.size, failed: failedSteps.size },
    updatedAt: nowIso(),
  };
}

function storeStatusOf(events: readonly RunEventEnvelope[]): string {
  let status = "created";
  for (const event of events) {
    if (event.type === "run.status-changed") {
      const payload = parseEventPayload("run.status-changed", event.payload);
      status = payload.to;
    }
  }
  return status;
}
