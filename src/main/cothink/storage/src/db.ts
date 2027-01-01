/**
 * Database adapter: the engine depends on this narrow synchronous interface,
 * not on better-sqlite3 types directly, so drivers can be swapped and tests
 * can run against `:memory:`.
 *
 * One serialized writer: all mutations go through `transaction`, which uses
 * IMMEDIATE transactions to serialize writers (blueprint §15.1).
 */

import BetterSqlite3 from "better-sqlite3";

export interface SqlRunResult {
  readonly changes: number | bigint;
  readonly lastInsertRowid: number | bigint;
}

export interface SqlStatement {
  run(...params: readonly unknown[]): SqlRunResult;
  get(...params: readonly unknown[]): unknown;
  all(...params: readonly unknown[]): unknown[];
}

export interface SqliteDatabase {
  prepare(sql: string): SqlStatement;
  exec(sql: string): void;
  transactionImmediate<T>(fn: () => T): T;
  pragma(source: string, params?: { simple?: boolean }): unknown;
  close(): void;
  readonly inTransaction: boolean;
  vacuumInto(targetPath: string): void;
}

export type SynchronousMode = "OFF" | "NORMAL" | "FULL" | "EXTRA";

export interface OpenDatabaseOptions {
  readonly path: string;
  readonly synchronous?: SynchronousMode;
  readonly busyTimeoutMs?: number;
  readonly foreignKeys?: boolean;
  readonly walAutoCheckpoint?: number;
}

/**
 * Durability policy: approval journals and action intents are the records
 * whose loss would be unsafe, so the default is synchronous=FULL under WAL.
 * Workloads that accept the documented power-loss risk may choose NORMAL;
 * this must be a deliberate configuration, never silent (blueprint §15.1).
 */
export const DEFAULT_SYNCHRONOUS: SynchronousMode = "FULL";

export function openDatabase(options: OpenDatabaseOptions): SqliteDatabase {
  const db = new BetterSqlite3(options.path, { fileMustExist: false });
  db.pragma(`journal_mode = WAL`);
  db.pragma(`synchronous = ${options.synchronous ?? DEFAULT_SYNCHRONOUS}`);
  db.pragma(`foreign_keys = ${options.foreignKeys === false ? "OFF" : "ON"}`);
  db.pragma(`busy_timeout = ${options.busyTimeoutMs ?? 5000}`);
  if (options.walAutoCheckpoint !== undefined) {
    db.pragma(`wal_autocheckpoint = ${options.walAutoCheckpoint}`);
  }
  return new BetterSqliteDatabaseAdapter(db);
}

class BetterSqliteDatabaseAdapter implements SqliteDatabase {
  constructor(private readonly db: BetterSqlite3.Database) {}

  prepare(sql: string): SqlStatement {
    const stmt = this.db.prepare(sql);
    return {
      run: (...params: readonly unknown[]) => {
        const result = stmt.run(...(params as unknown[]));
        return { changes: result.changes, lastInsertRowid: result.lastInsertRowid };
      },
      get: (...params: readonly unknown[]) => stmt.get(...(params as unknown[])) as unknown,
      all: (...params: readonly unknown[]) => stmt.all(...(params as unknown[])) as unknown[],
    };
  }

  exec(sql: string): void {
    this.db.exec(sql);
  }

  transactionImmediate<T>(fn: () => T): T {
    // better-sqlite3 transactions default to deferred; wrap in IMMEDIATE via
    // manual BEGIN IMMEDIATE for cross-process writer serialization.
    if (this.db.inTransaction) {
      return fn();
    }
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // rollback itself failed; surface the original error
      }
      throw error;
    }
  }

  get inTransaction(): boolean {
    return this.db.inTransaction;
  }

  pragma(source: string, params?: { simple?: boolean }): unknown {
    return params === undefined ? this.db.pragma(source) : this.db.pragma(source, params);
  }

  close(): void {
    this.db.close();
  }

  vacuumInto(targetPath: string): void {
    this.db.exec(`VACUUM INTO '${targetPath.replace(/'/gu, "''")}'`);
  }
}

export function isRow(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function rowString(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  if (typeof value !== "string") {
    throw new TypeError(`column ${key} expected string, got ${typeof value}`);
  }
  return value;
}

export function rowNullableString(row: Record<string, unknown>, key: string): string | null {
  const value = row[key];
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "string") {
    throw new TypeError(`column ${key} expected string|null, got ${typeof value}`);
  }
  return value;
}

export function rowInt(row: Record<string, unknown>, key: string): number {
  const value = row[key];
  if (typeof value !== "number") {
    throw new TypeError(`column ${key} expected number, got ${typeof value}`);
  }
  return value;
}

export function rowNullableInt(row: Record<string, unknown>, key: string): number | null {
  const value = row[key];
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "number") {
    throw new TypeError(`column ${key} expected number|null, got ${typeof value}`);
  }
  return value;
}

export function rowBool(row: Record<string, unknown>, key: string): boolean {
  const value = row[key];
  if (typeof value !== "number" || (value !== 0 && value !== 1)) {
    throw new TypeError(`column ${key} expected 0/1, got ${String(value)}`);
  }
  return value === 1;
}

export function parseJsonColumn<T>(row: Record<string, unknown>, key: string, parse: (raw: string) => T): T {
  return parse(rowString(row, key));
}

export class StorageError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "StorageError";
    this.code = code;
  }
}
