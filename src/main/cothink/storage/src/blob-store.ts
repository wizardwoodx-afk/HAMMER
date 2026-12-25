/**
 * Content-addressed blob store: deduplicated storage for tool outputs,
 * context excerpts, and diff previews referenced by digest. Small blobs
 * live inline in SQLite; large ones spill to a content-addressed file
 * tree. Every reference is verified by hash on read.
 */

import * as nodeCrypto from "node:crypto";
import * as nodeFs from "node:fs";
import * as nodePath from "node:path";
import type { SqliteDatabase } from "./db.js";

export interface BlobRecord {
  readonly digest: string;
  readonly bytes: number;
  readonly storedAt: string;
  readonly inlineText: string | null;
  readonly spilledPath: string | null;
  readonly refs: number;
}

const INLINE_LIMIT = 8_192;
const MAX_BLOB_BYTES = 64 * 1024 * 1024;

export class BlobStore {
  private readonly db: SqliteDatabase;
  private readonly spillDir: string;

  constructor(db: SqliteDatabase, spillDir: string) {
    this.db = db;
    this.spillDir = spillDir;
    nodeFs.mkdirSync(spillDir, { recursive: true });
    db.exec(`CREATE TABLE IF NOT EXISTS blobs (
      digest TEXT PRIMARY KEY,
      bytes INTEGER NOT NULL,
      stored_at TEXT NOT NULL,
      inline_text TEXT,
      spilled_path TEXT,
      refs INTEGER NOT NULL DEFAULT 1
    )`);
  }

  /** Store content; returns its digest. Identical content dedupes. */
  put(text: string): string {
    const buffer = Buffer.from(text, "utf8");
    if (buffer.length > MAX_BLOB_BYTES) {
      throw new Error(`blob exceeds ${MAX_BLOB_BYTES} bytes`);
    }
    const digest = `sha256:${nodeCrypto.createHash("sha256").update(buffer).digest("hex")}`;
    const existing = this.stat(digest);
    if (existing !== null) {
      this.db.prepare(`UPDATE blobs SET refs = refs + 1 WHERE digest = ?`).run(digest);
      return digest;
    }
    const now = new Date().toISOString();
    if (buffer.length <= INLINE_LIMIT) {
      this.db
        .prepare(`INSERT INTO blobs (digest, bytes, stored_at, inline_text, spilled_path, refs) VALUES (?, ?, ?, ?, NULL, 1)`)
        .run(digest, buffer.length, now, text);
      return digest;
    }
    // Spill: two-level fan-out by digest prefix.
    const shard = digest.slice(7, 9);
    const dir = nodePath.join(this.spillDir, shard);
    nodeFs.mkdirSync(dir, { recursive: true });
    const filePath = nodePath.join(dir, `${digest.slice(7)}.blob`);
    if (!nodeFs.existsSync(filePath)) {
      nodeFs.writeFileSync(filePath, buffer);
    }
    this.db
      .prepare(`INSERT INTO blobs (digest, bytes, stored_at, inline_text, spilled_path, refs) VALUES (?, ?, ?, NULL, ?, 1)`)
      .run(digest, buffer.length, now, filePath);
    return digest;
  }

  /** Read content by digest; verifies the hash before returning. */
  get(digest: string): string | null {
    const row = this.db.prepare(`SELECT * FROM blobs WHERE digest = ?`).get(digest) as
      | { inline_text: string | null; spilled_path: string | null }
      | undefined;
    if (row === undefined) {
      return null;
    }
    if (row.inline_text !== null) {
      if (this.digestOf(row.inline_text) !== digest) {
        throw new Error(`blob ${digest.slice(7, 19)} failed inline hash verification`);
      }
      return row.inline_text;
    }
    if (row.spilled_path === null || !nodeFs.existsSync(row.spilled_path)) {
      return null;
    }
    const text = nodeFs.readFileSync(row.spilled_path, "utf8");
    if (this.digestOf(text) !== digest) {
      throw new Error(`blob ${digest.slice(7, 19)} failed spill hash verification`);
    }
    return text;
  }

  stat(digest: string): BlobRecord | null {
    const row = this.db.prepare(`SELECT * FROM blobs WHERE digest = ?`).get(digest) as Record<string, unknown> | undefined;
    if (row === undefined) {
      return null;
    }
    return {
      digest: String(row.digest),
      bytes: Number(row.bytes),
      storedAt: String(row.stored_at),
      inlineText: row.inline_text === null ? null : String(row.inline_text),
      spilledPath: row.spilled_path === null ? null : String(row.spilled_path),
      refs: Number(row.refs),
    };
  }

  /** Drop one reference; delete when unreferenced. */
  release(digest: string): boolean {
    const record = this.stat(digest);
    if (record === null) {
      return false;
    }
    if (record.refs > 1) {
      this.db.prepare(`UPDATE blobs SET refs = refs - 1 WHERE digest = ?`).run(digest);
      return false;
    }
    if (record.spilledPath !== null) {
      try {
        nodeFs.rmSync(record.spilledPath, { force: true });
      } catch {
        // best effort
      }
    }
    this.db.prepare(`DELETE FROM blobs WHERE digest = ?`).run(digest);
    return true;
  }

  /** Garbage collection: remove blobs with zero refs or missing spill files. */
  sweep(): { removed: number; orphans: number; total: number } {
    const rows = this.db.prepare(`SELECT digest, spilled_path, refs FROM blobs`).all() as { digest: string; spilled_path: string | null; refs: number }[];
    let removed = 0;
    let orphans = 0;
    for (const row of rows) {
      if (Number(row.refs) <= 0) {
        this.db.prepare(`DELETE FROM blobs WHERE digest = ?`).run(row.digest);
        removed += 1;
        continue;
      }
      if (row.spilled_path !== null && !nodeFs.existsSync(row.spilled_path)) {
        this.db.prepare(`DELETE FROM blobs WHERE digest = ?`).run(row.digest);
        orphans += 1;
      }
    }
    return { removed, orphans, total: rows.length };
  }

  stats(): { total: number; inline: number; spilled: number; bytes: number } {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS total, SUM(CASE WHEN inline_text IS NOT NULL THEN 1 ELSE 0 END) AS inline, SUM(CASE WHEN spilled_path IS NOT NULL THEN 1 ELSE 0 END) AS spilled, COALESCE(SUM(bytes), 0) AS bytes FROM blobs`)
      .get() as { total: number; inline: number | null; spilled: number | null; bytes: number };
    return {
      total: Number(row.total),
      inline: Number(row.inline ?? 0),
      spilled: Number(row.spilled ?? 0),
      bytes: Number(row.bytes),
    };
  }

  private digestOf(text: string): string {
    return `sha256:${nodeCrypto.createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex")}`;
  }
}
