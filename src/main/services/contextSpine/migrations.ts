// Schema migration runner for context_spine.db.
//
// The spine historically relied on ad-hoc `CREATE TABLE IF NOT EXISTS` DDL,
// which silently no-ops against an existing file and cannot apply a future
// column/constraint change. This module introduces `PRAGMA user_version` plus
// an ordered migration list so pending schema changes run in a transaction
// before any ad-hoc DDL. Migration 1 is the v1 baseline (the two core tables);
// the FTS5 virtual table stays best-effort in the engine because an FTS5-less
// build must degrade gracefully instead of rolling back the whole migration.

/** Minimal SQLite handle surface the runner needs (node:sqlite DatabaseSync). */
export interface MigrationDb {
  exec(sql: string): void
  prepare(sql: string): {
    get(...params: unknown[]): unknown
    all(...params: unknown[]): unknown[]
    run(...params: unknown[]): unknown
  }
}

export interface Migration {
  /** Monotonic version; applied in ascending order. */
  version: number
  /** Apply this migration. Runs inside a transaction with the version bump. */
  up(db: MigrationDb): void
}

/** Ordered schema migrations. Append new entries with the next version. */
export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS spine_entries (
          id TEXT PRIMARY KEY,
          uri TEXT NOT NULL,
          title TEXT NOT NULL,
          source TEXT NOT NULL,
          snippet TEXT NOT NULL,
          full_text TEXT NOT NULL,
          hash TEXT NOT NULL,
          citation_id TEXT NOT NULL,
          timestamp TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS spine_deltas (
          id TEXT PRIMARY KEY,
          uri TEXT NOT NULL,
          change_type TEXT NOT NULL,
          hash TEXT NOT NULL,
          timestamp TEXT NOT NULL
        );
      `)
    }
  }
]

/** Highest migration version available. */
export const LATEST_VERSION: number = MIGRATIONS.reduce(
  (max, m) => Math.max(max, m.version),
  0
)

/** Read the applied schema version from `PRAGMA user_version` (0 if unset). */
export function readUserVersion(db: MigrationDb): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined
  return Number(row?.user_version ?? 0)
}

/**
 * Apply every migration newer than the DB's current `user_version`, each in a
 * single transaction together with its version bump. Returns the resulting
 * version. No-op (returns current version) when the DB is already current.
 */
export function runMigrations(db: MigrationDb, migrations: Migration[] = MIGRATIONS): number {
  const current = readUserVersion(db)
  const pending = migrations
    .filter((m) => m.version > current)
    .sort((a, b) => a.version - b.version)
  if (pending.length === 0) return current

  db.exec('BEGIN')
  try {
    for (const migration of pending) {
      migration.up(db)
      db.exec(`PRAGMA user_version = ${migration.version}`)
    }
    db.exec('COMMIT')
  } catch (err) {
    try {
      db.exec('ROLLBACK')
    } catch {
      // ignore rollback failure; surface the original error
    }
    throw err
  }
  return readUserVersion(db)
}