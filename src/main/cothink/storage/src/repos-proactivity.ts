/**
 * Repositories for the proactivity-depth layer (migration v10): signal
 * events (the Stage A dedupe and rate ledger) and notification decisions
 * (blueprint §11.4 persistence). Rows are parsed through the contracts
 * schemas on the way out, like every other repository.
 */

import {
  NotificationDecisionSchema,
  SignalEventSchema,
  type NotificationDecision,
  type SignalEvent,
} from "@co-think/contracts";
import { rowNullableString, rowString, type SqliteDatabase } from "./db.js";

function num(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

function json<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string" || value.length === 0) {
    return fallback;
  }
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

/* ------------------------------------------------------------------ *
 * Signal events
 * ------------------------------------------------------------------ */

export interface RecordedSignalEvent extends SignalEvent {
  readonly admitted: boolean;
  readonly rejectReason: string | null;
}

export class SignalEventRepository {
  constructor(private readonly db: SqliteDatabase) {}

  /**
   * Insert-or-ignore on the deduplication key. Returns true when this call
   * was the first sighting — the caller's ticket to process the event.
   */
  recordFirstSighting(event: SignalEvent, admitted: boolean, rejectReason: string | null = null): boolean {
    const result = this.db
      .prepare(
        `INSERT OR IGNORE INTO signal_events (id, source_id, source_event_id, kind, observed_at, occurred_at,
           source_revision, consent_scope_id, sensitivity, payload_ref, expires_at, deduplication_key, admitted, reject_reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.id,
        event.sourceId,
        event.sourceEventId,
        event.kind,
        event.observedAt,
        event.occurredAt,
        event.sourceRevision,
        event.consentScopeId,
        event.sensitivity,
        event.payloadRef,
        event.expiresAt,
        event.deduplicationKey,
        admitted ? 1 : 0,
        rejectReason,
      );
    return Number(result.changes) === 1;
  }

  /** Whether this deduplication key was already seen (whether or not admitted). */
  seen(deduplicationKey: string): boolean {
    const row = this.db
      .prepare(`SELECT 1 AS one FROM signal_events WHERE deduplication_key = ? LIMIT 1`)
      .get(deduplicationKey) as { one: number } | undefined;
    return row !== undefined;
  }

  /** Events admitted inside the window; the Stage A rate budget reads this. */
  countAdmittedSince(since: string): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS n FROM signal_events WHERE admitted = 1 AND observed_at >= ?`)
      .get(since) as { n: number };
    return Number(row.n);
  }

  /** Drop expired rows so the ledger cannot grow without bound. */
  purgeExpired(now: string): number {
    const result = this.db
      .prepare(`DELETE FROM signal_events WHERE expires_at IS NOT NULL AND expires_at <= ?`)
      .run(now);
    return Number(result.changes);
  }

  count(): number {
    const row = this.db.prepare(`SELECT COUNT(*) AS n FROM signal_events`).get() as { n: number };
    return Number(row.n);
  }
}

/* ------------------------------------------------------------------ *
 * Notification decisions
 * ------------------------------------------------------------------ */

export class NotificationDecisionRepository {
  constructor(private readonly db: SqliteDatabase) {}

  record(decision: NotificationDecision): void {
    this.db
      .prepare(
        `INSERT INTO notification_decisions (id, opportunity_id, policy_version, channel, decision,
           reason_codes_json, source_revisions_json, expires_at, budget_consumed, decided_at, delivered_at, fresh_at_delivery)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        decision.id,
        decision.opportunityId,
        decision.policyVersion,
        decision.channel,
        decision.decision,
        JSON.stringify(decision.reasonCodes),
        JSON.stringify(decision.sourceRevisions),
        decision.expiresAt,
        decision.budgetConsumed,
        decision.decidedAt,
        decision.deliveredAt,
        decision.freshAtDelivery,
      );
  }

  /** The latest decision for an opportunity, if any. */
  latestFor(opportunityId: string): NotificationDecision | null {
    const row = this.db
      .prepare(`SELECT * FROM notification_decisions WHERE opportunity_id = ? ORDER BY decided_at DESC LIMIT 1`)
      .get(opportunityId) as Record<string, unknown> | undefined;
    return row === undefined ? null : this.fromRow(row);
  }

  /** Decisions still awaiting delivery, oldest first. */
  pendingDelivery(limit = 100): readonly NotificationDecision[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM notification_decisions WHERE decision = 'surface' AND delivered_at IS NULL ORDER BY decided_at LIMIT ?`,
      )
      .all(limit) as Record<string, unknown>[];
    return rows.map((row) => this.fromRow(row));
  }

  markDelivered(id: string, at: string, freshAtDelivery: boolean): void {
    this.db
      .prepare(`UPDATE notification_decisions SET delivered_at = ?, fresh_at_delivery = ? WHERE id = ?`)
      .run(at, freshAtDelivery ? 1 : 0, id);
  }

  recent(since: string, limit = 200): readonly NotificationDecision[] {
    const rows = this.db
      .prepare(`SELECT * FROM notification_decisions WHERE decided_at >= ? ORDER BY decided_at DESC LIMIT ?`)
      .all(since, limit) as Record<string, unknown>[];
    return rows.map((row) => this.fromRow(row));
  }

  private fromRow(row: Record<string, unknown>): NotificationDecision {
    return NotificationDecisionSchema.parse({
      id: rowString(row, "id"),
      opportunityId: rowString(row, "opportunity_id"),
      policyVersion: rowString(row, "policy_version"),
      channel: rowString(row, "channel"),
      decision: rowString(row, "decision"),
      reasonCodes: json<string[]>(row.reason_codes_json, []),
      sourceRevisions: json<string[]>(row.source_revisions_json, []),
      expiresAt: rowNullableString(row, "expires_at"),
      budgetConsumed: num(row.budget_consumed),
      decidedAt: rowString(row, "decided_at"),
      deliveredAt: rowNullableString(row, "delivered_at"),
      freshAtDelivery: row.fresh_at_delivery === null || row.fresh_at_delivery === undefined ? null : num(row.fresh_at_delivery) === 1,
    });
  }
}
