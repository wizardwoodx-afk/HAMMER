/**
 * Undo ledger (blueprint §5.2 CW-012): durable, cross-restart record of
 * every committed local write with its backup location. Backs an
 * application-level "undo last write" command that survives restarts and
 * refuses to clobber later edits — same semantics as the staged writer's
 * in-memory log, persisted.
 */

import * as nodeFs from "node:fs";
import * as nodePath from "node:path";
import { contentHashOfUtf8, nowIso } from "@co-think/contracts";
import type { SqliteDatabase } from "./db.js";

export interface UndoEntry {
  readonly id: string;
  readonly runId: string;
  readonly actionId: string;
  readonly targetPath: string;
  readonly backupPath: string | null;
  readonly originalHash: string | null;
  readonly committedHash: string;
  readonly committedAt: string;
  readonly undoneAt: string | null;
  readonly undoneBy: string | null;
}

export type UndoOutcome =
  | { readonly outcome: "undone"; readonly restoredFrom: string | null }
  | { readonly outcome: "already-undone" }
  | { readonly outcome: "conflict"; readonly reason: string }
  | { readonly outcome: "missing-backup"; readonly reason: string }
  | { readonly outcome: "not-found" };

export class UndoLedger {
  private readonly db: SqliteDatabase;

  constructor(db: SqliteDatabase) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS undo_ledger (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      action_id TEXT NOT NULL,
      target_path TEXT NOT NULL,
      backup_path TEXT,
      original_hash TEXT,
      committed_hash TEXT NOT NULL,
      committed_at TEXT NOT NULL,
      undone_at TEXT,
      undone_by TEXT
    )`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_undo_target ON undo_ledger(target_path, committed_at)`);
  }

  /** Record a committed write (called right after a successful commit). */
  record(input: {
    readonly runId: string;
    readonly actionId: string;
    readonly targetPath: string;
    readonly backupPath: string | null;
    readonly originalHash: string | null;
    readonly committedHash: string;
  }): UndoEntry {
    const entry: UndoEntry = {
      id: `undo-${crypto.randomUUID()}`,
      ...input,
      committedAt: nowIso(),
      undoneAt: null,
      undoneBy: null,
    };
    this.db
      .prepare(
        `INSERT INTO undo_ledger (id, run_id, action_id, target_path, backup_path, original_hash, committed_hash, committed_at, undone_at, undone_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
      )
      .run(
        entry.id,
        entry.runId,
        entry.actionId,
        entry.targetPath,
        entry.backupPath,
        entry.originalHash,
        entry.committedHash,
        entry.committedAt,
      );
    return entry;
  }

  /** Latest committed, not-yet-undone write for a target path. */
  latestFor(targetPath: string): UndoEntry | null {
    const row = this.db
      .prepare(`SELECT * FROM undo_ledger WHERE target_path = ? AND undone_at IS NULL ORDER BY committed_at DESC LIMIT 1`)
      .get(targetPath) as Record<string, unknown> | undefined;
    return row === undefined ? null : this.rowToEntry(row);
  }

  /** Most recent undoable entry overall (for the global undo command). */
  latestUndoable(): UndoEntry | null {
    const row = this.db
      .prepare(`SELECT * FROM undo_ledger WHERE undone_at IS NULL ORDER BY committed_at DESC LIMIT 1`)
      .get() as Record<string, unknown> | undefined;
    return row === undefined ? null : this.rowToEntry(row);
  }

  listForRun(runId: string): readonly UndoEntry[] {
    const rows = this.db
      .prepare(`SELECT * FROM undo_ledger WHERE run_id = ? ORDER BY committed_at DESC`)
      .all(runId) as Record<string, unknown>[];
    return rows.map((row) => this.rowToEntry(row));
  }

  /**
   * Undo one entry: restore the backup (or delete created files), refusing
   * to overwrite content that changed after the commit.
   */
  undo(entryId: string, undoneBy: "user" | "system" = "user"): UndoOutcome {
    const row = this.db.prepare(`SELECT * FROM undo_ledger WHERE id = ?`).get(entryId) as Record<string, unknown> | undefined;
    if (row === undefined) {
      return { outcome: "not-found" };
    }
    const entry = this.rowToEntry(row);
    if (entry.undoneAt !== null) {
      return { outcome: "already-undone" };
    }

    const targetExists = nodeFs.existsSync(entry.targetPath);
    if (targetExists) {
      const current = contentHashOfUtf8(nodeFs.readFileSync(entry.targetPath, "utf8"));
      if (current !== entry.committedHash) {
        return { outcome: "conflict", reason: "the file changed after this write; undo would overwrite later edits" };
      }
    }

    if (entry.backupPath === null) {
      // The write CREATED the file: undo removes it.
      if (targetExists) {
        nodeFs.rmSync(entry.targetPath, { force: true });
      }
      this.markUndone(entry, undoneBy);
      return { outcome: "undone", restoredFrom: null };
    }

    if (!nodeFs.existsSync(entry.backupPath)) {
      return { outcome: "missing-backup", reason: "the backup file is gone" };
    }
    // Restore the backup atomically: copy to temp, rename over target.
    const temp = `${entry.targetPath}.cowork-undo-${Date.now()}`;
    nodeFs.copyFileSync(entry.backupPath, temp);
    const parent = nodePath.dirname(entry.targetPath);
    nodeFs.mkdirSync(parent, { recursive: true });
    nodeFs.renameSync(temp, entry.targetPath);
    this.markUndone(entry, undoneBy);
    return { outcome: "undone", restoredFrom: entry.backupPath };
  }

  /** Undo the newest write for a specific file (UI convenience). */
  undoLatestFor(targetPath: string): UndoOutcome {
    const entry = this.latestFor(targetPath);
    if (entry === null) {
      return { outcome: "not-found" };
    }
    return this.undo(entry.id);
  }

  /** Prune undone entries older than N days (retention hook). */
  prune(days = 30): number {
    const cutoff = new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();
    const result = this.db.prepare(`DELETE FROM undo_ledger WHERE undone_at IS NOT NULL AND undone_at < ?`).run(cutoff);
    return Number(result.changes);
  }

  stats(): { total: number; undoable: number; undone: number } {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS total, SUM(CASE WHEN undone_at IS NULL THEN 1 ELSE 0 END) AS undoable, SUM(CASE WHEN undone_at IS NOT NULL THEN 1 ELSE 0 END) AS undone FROM undo_ledger`)
      .get() as { total: number; undoable: number | null; undone: number | null };
    return { total: Number(row.total), undoable: Number(row.undoable ?? 0), undone: Number(row.undone ?? 0) };
  }

  private markUndone(entry: UndoEntry, undoneBy: "user" | "system"): void {
    this.db
      .prepare(`UPDATE undo_ledger SET undone_at = ?, undone_by = ? WHERE id = ?`)
      .run(nowIso(), undoneBy, entry.id);
  }

  private rowToEntry(row: Record<string, unknown>): UndoEntry {
    return {
      id: String(row.id),
      runId: String(row.run_id),
      actionId: String(row.action_id),
      targetPath: String(row.target_path),
      backupPath: row.backup_path === null ? null : String(row.backup_path),
      originalHash: row.original_hash === null ? null : String(row.original_hash),
      committedHash: String(row.committed_hash),
      committedAt: String(row.committed_at),
      undoneAt: row.undone_at === null ? null : String(row.undone_at),
      undoneBy: row.undone_by === null ? null : String(row.undone_by),
    };
  }
}
