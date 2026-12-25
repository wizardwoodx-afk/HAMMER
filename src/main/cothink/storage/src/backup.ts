/**
 * Backup, restore, and retention (blueprint §3.2 "retention", CW-004
 * backup/restore acceptance).
 *
 * `backupTo` uses SQLite VACUUM INTO, producing a compact consistent copy
 * without blocking readers. Retention deletes runs older than the configured
 * age across all tables and the FTS index, honoring explicit user policy.
 */

import * as nodeFs from "node:fs";
import { nowIso, type IsoTimestamp } from "@co-think/contracts";
import { StorageError, type SqliteDatabase } from "./db.js";
import type { EventStore } from "./event-store.js";
import type { RunRepository } from "./repos-core.js";

export interface BackupResult {
  readonly targetPath: string;
  readonly bytes: number;
  readonly at: IsoTimestamp;
}

export function backupTo(db: SqliteDatabase, targetPath: string): BackupResult {
  const parent = targetPath.replace(/[/\\][^/\\]+$/u, "");
  if (parent.length > 0 && !nodeFs.existsSync(parent)) {
    throw new StorageError("storage/backup-failed", "backup parent directory missing");
  }
  if (nodeFs.existsSync(targetPath)) {
    throw new StorageError("storage/backup-failed", "backup target already exists");
  }
  try {
    db.vacuumInto(targetPath);
  } catch (error) {
    throw new StorageError("storage/backup-failed", `vacuum into failed: ${(error as Error).message}`);
  }
  const stat = nodeFs.statSync(targetPath);
  return { targetPath, bytes: stat.size, at: nowIso() };
}

export interface RestoreResult {
  readonly restoredFrom: string;
  readonly bytes: number;
  readonly integrityOk: boolean;
}

/** Integrity-check a backup file before swapping it in. */
export function checkBackupIntegrity(backupPath: string): boolean {
  const check = new (require("better-sqlite3") as typeof import("better-sqlite3"))(backupPath, {
    readonly: true,
    fileMustExist: true,
  });
  try {
    const row = check.pragma("integrity_check", { simple: true }) as unknown;
    return row === "ok";
  } finally {
    check.close();
  }
}

export interface RetentionPolicy {
  readonly keepDays: number;
  readonly maxRuns: number;
}

export const DEFAULT_RETENTION: RetentionPolicy = {
  keepDays: 180,
  maxRuns: 5000,
};

export interface RetentionResult {
  readonly deletedRuns: readonly string[];
  readonly deletedEvents: number;
  readonly at: IsoTimestamp;
}

export function applyRetention(
  db: SqliteDatabase,
  events: EventStore,
  runs: RunRepository,
  policy: RetentionPolicy,
): RetentionResult {
  const cutoff = new Date(Date.now() - policy.keepDays * 24 * 3600 * 1000).toISOString();
  const all = runs.list(1_000_000, false);
  const overAge = all.filter((run) => run.updatedAt < cutoff);
  const excess = Math.max(0, all.length - policy.maxRuns);
  const toDelete = new Set<string>([...overAge.map((run) => run.id), ...all.slice(all.length - excess).map((run) => run.id)]);
  let deletedEvents = 0;
  for (const runId of toDelete) {
    deletedEvents += events.deleteRunEvents(runId);
    runs.delete(runId);
  }
  return { deletedRuns: [...toDelete], deletedEvents, at: nowIso() };
}

export function storageStats(db: SqliteDatabase): { pageSize: number; pageCount: number; freelist: number; bytes: number } {
  const pageSize = Number(db.pragma("page_size", { simple: true }) as number);
  const pageCount = Number(db.pragma("page_count", { simple: true }) as number);
  const freelist = Number(db.pragma("freelist_count", { simple: true }) as number);
  return { pageSize, pageCount, freelist, bytes: pageSize * pageCount };
}
