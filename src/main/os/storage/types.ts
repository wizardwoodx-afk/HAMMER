/**
 * SelfImpulse OS — storage/types
 *
 * The persistence contract. The embedded engine (storage/engine.ts) provides
 * an encrypted, atomic, space-scoped table store with a driver interface so
 * production can swap in Postgres per-space databases without touching a
 * single service above this line.
 */

import type { Space } from "../kernel/space";
import type { TableName } from "../schemas/shared";

/** Query direction for ordered scans. */
export type ScanOrder = "asc" | "desc";

export interface TableQuery {
  /** Equality filters on top-level fields (AND-combined). */
  where?: Record<string, unknown>;
  /** Field + direction for ordering (uses an index when available). */
  orderBy?: { field: string; order: ScanOrder };
  limit?: number;
  offset?: number;
}

export interface TableStats {
  table: TableName;
  rows: number;
  bytesOnDisk: number;
  lastWriteAt: string | null;
}

/**
 * SpaceTable — one table inside ONE space's database. Every row is JSON with
 * a string id. Content fields are sealed envelopes by convention (…Enc).
 */
export interface SpaceTable<R extends { id: string }> {
  readonly table: TableName;
  readonly space: Space;

  get(id: string): Promise<R | null>;
  put(row: R): Promise<void>; // upsert
  delete(id: string, opts?: { soft?: boolean; deletedAt?: string }): Promise<boolean>;
  count(where?: TableQuery["where"]): Promise<number>;
  find(query: TableQuery): Promise<R[]>;
  first(where: Record<string, unknown>): Promise<R | null>;
  /** Atomic read-modify-write with a revision guard against lost updates. */
  update(id: string, fn: (row: R) => R | null): Promise<R | null>;
  /** Iterate all rows (compaction, export). */
  all(): Promise<R[]>;
  stats(): Promise<TableStats>;
}

/** A space's database: family of tables sharing one encrypted store file. */
export interface SpaceStore {
  readonly space: Space;
  readonly root: string;

  table<R extends { id: string }>(name: TableName): SpaceTable<R>;
  /** Flush + fsync (call before process exit / after critical writes). */
  flush(): Promise<void>;
  /** Whole-store encrypted export envelope (data rights: export). */
  exportEnvelope(): Promise<string>;
  /** Permanently destroy the space's data (data rights: delete). */
  destroy(): Promise<void>;
  /** Stats across all tables. */
  stats(): Promise<TableStats[]>;
}

/** The driver interface production deployments implement. */
export interface StorageDriver {
  readonly id: string;
  open(space: Space, root: string, opts: StorageOpenOpts): Promise<SpaceStore>;
}

export interface StorageOpenOpts {
  /** Root secret for key derivation (wall/keys). */
  rootSecret: string;
  /** Deferred writes batching (ms). 0 = write-through. */
  flushIntervalMs?: number;
}
