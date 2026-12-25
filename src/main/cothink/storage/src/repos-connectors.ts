/**
 * Repository for per-connection synchronization state (migration v8).
 *
 * One row per account: the adapter's resume cursor, the provider revision it
 * last saw, when it last succeeded, and how long it must wait before trying
 * again. The row is the whole memory of the sync loop — no session state.
 */

import { ConnectorSyncStateSchema, type ConnectorSyncState } from "@co-think/contracts";
import { rowNullableString, rowString, type SqliteDatabase } from "./db.js";

function num(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

export class ConnectorSyncStateRepository {
  constructor(private readonly db: SqliteDatabase) {}

  get(accountId: string): ConnectorSyncState | null {
    const row = this.db.prepare(`SELECT * FROM connector_sync_state WHERE account_id = ?`).get(accountId) as
      | Record<string, unknown>
      | undefined;
    if (row === undefined) return null;
    return ConnectorSyncStateSchema.parse({
      accountId: rowString(row, "account_id"),
      cursor: rowNullableString(row, "cursor"),
      providerRevision: rowNullableString(row, "provider_revision"),
      lastSuccessAt: rowNullableString(row, "last_success_at"),
      failureCount: num(row.failure_count),
      backoffUntil: rowNullableString(row, "backoff_until"),
      updatedAt: rowString(row, "updated_at"),
    });
  }

  /** Read-or-create: a fresh account starts with a clean state row. */
  ensure(accountId: string, now: string): ConnectorSyncState {
    const existing = this.get(accountId);
    if (existing !== null) return existing;
    const fresh: ConnectorSyncState = {
      accountId,
      cursor: null,
      providerRevision: null,
      lastSuccessAt: null,
      failureCount: 0,
      backoffUntil: null,
      updatedAt: now,
    };
    this.upsert(fresh);
    return fresh;
  }

  upsert(state: ConnectorSyncState): void {
    this.db
      .prepare(
        `INSERT INTO connector_sync_state (account_id, cursor, provider_revision, last_success_at, failure_count, backoff_until, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(account_id) DO UPDATE SET
           cursor = excluded.cursor,
           provider_revision = excluded.provider_revision,
           last_success_at = excluded.last_success_at,
           failure_count = excluded.failure_count,
           backoff_until = excluded.backoff_until,
           updated_at = excluded.updated_at`,
      )
      .run(
        state.accountId,
        state.cursor,
        state.providerRevision,
        state.lastSuccessAt,
        state.failureCount,
        state.backoffUntil,
        state.updatedAt,
      );
  }

  delete(accountId: string): void {
    this.db.prepare(`DELETE FROM connector_sync_state WHERE account_id = ?`).run(accountId);
  }
}
