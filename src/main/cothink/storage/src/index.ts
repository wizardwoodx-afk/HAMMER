/**
 * @co-think/storage — SQLite persistence: migrations, event store, FTS,
 * repositories, recovery, backup/retention.
 *
 * One serialized database writer; related mutations (event append,
 * projection update, intent recording) happen in single transactions.
 */

export * from "./db.js";
export * from "./migrations.js";
export * from "./fts.js";
export * from "./event-store.js";
export * from "./repos-core.js";
export * from "./repos-policy.js";
export * from "./repos-artifacts.js";
export * from "./repos-skills.js";
export * from "./repos-workspace.js";
export * from "./repos-knowledge.js";
export * from "./repos-commitments.js";
export * from "./repos-connectors.js";
export * from "./repos-playbooks.js";
export * from "./repos-proactivity.js";
export * from "./indexer.js";
export * from "./search-service.js";
export * from "./event-query.js";
export * from "./integrity.js";
export * from "./metrics-store.js";
export * from "./retention.js";
export * from "./reconciliation.js";
export * from "./blob-store.js";
export * from "./undo-ledger.js";
export * from "./watch.js";
export * from "./analytics.js";
export * from "./recovery.js";
export * from "./backup.js";

import { openDatabase, type SqliteDatabase, type OpenDatabaseOptions, type SqlStatement } from "./db.js";
import { runMigrations } from "./migrations.js";

/** Open, migrate, and return a ready database plus its event store deps. */
export function openAndMigrate(options: OpenDatabaseOptions, now: string): SqliteDatabase {
  const db: SqliteDatabase = openDatabase(options);
  runMigrations(db, now);
  return db;
}

export type { SqlStatement };
