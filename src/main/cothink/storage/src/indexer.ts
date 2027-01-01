/**
 * Workspace file index: FTS5 over text extracted from granted roots
 * (blueprint §16.2, ADR-009 — lexical retrieval first, metadata filters).
 *
 * Privacy rules:
 *  - Only user-approved roots are indexed, only supported text formats, only
 *    under size limits.
 *  - Every search enforces CURRENT permissions: results are filtered against
 *    active grants at query time; revocation invalidates cached snippets
 *    because snippets are extracted on demand, not stored.
 *  - Internal app directories and hidden entries are never indexed.
 */

import * as nodeFs from "node:fs";
import * as nodePath from "node:path";
import { contentHashOfUtf8 } from "@co-think/contracts";
import { defaultPathFs, realpathInside } from "@co-think/policy";
import { createFts, type EventFts } from "./fts.js";
import type { SqliteDatabase as Db } from "./db.js";

export interface FileIndexEntry {
  readonly rowid: number;
  readonly root: string;
  readonly path: string;
  readonly size: number;
  readonly modifiedAt: string;
  readonly contentHash: string;
  readonly format: string;
}

export interface IndexStats {
  readonly entries: number;
  readonly bytesIndexed: number;
  readonly roots: readonly string[];
  readonly lastIndexedAt: string | null;
}

export interface WorkspaceHit {
  readonly path: string;
  readonly root: string;
  readonly score: number;
  readonly lineNo: number;
  readonly excerpt: string;
}

export interface WorkspaceQuery {
  readonly text: string;
  readonly allowedRoots: readonly string[];
  readonly maxHits: number;
  readonly maxExcerptChars: number;
}

/** A query-time excerpt that was refused because the indexed path escaped its root. */
export interface ExcerptRefusal {
  readonly root: string;
  readonly path: string;
  readonly reason: string;
}

const INDEXABLE_EXTENSIONS = new Set([
  "txt", "md", "markdown", "csv", "tsv", "json", "jsonl", "yaml", "yml", "html", "css", "js", "mjs", "cjs",
  "ts", "tsx", "jsx", "py", "rb", "go", "rs", "java", "kt", "swift", "c", "h", "cpp", "hpp", "cs", "php",
  "sh", "bash", "sql", "toml", "ini", "cfg", "conf", "xml", "svg", "log",
]);

const MAX_FILE_BYTES = 1_048_576;
const MAX_FILES_PER_RUN = 20_000;
const IGNORED = new Set([".cowork-staging", ".cowork-backups", ".cowork-capsules", ".git", "node_modules", ".DS_Store"]);

function formatOf(name: string): string {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  return INDEXABLE_EXTENSIONS.has(ext) ? ext : "other";
}

export class WorkspaceIndexer {
  private readonly db: Db;
  private readonly fts: EventFts;
  /** Recent excerpt refusals (containment failures at query time), newest last. */
  private readonly refusals: ExcerptRefusal[] = [];

  constructor(db: Db) {
    this.db = db;
    this.fts = createFts(db, "file_fts");
  }

  /**
   * Reindex (full sweep) a set of granted roots. Cancellation honored via
   * signal; extraction caps bound the work. Incremental refresh compares
   * content hashes and skips unchanged files.
   */
  reindexRoots(roots: readonly string[], signal: AbortSignal): { indexed: number; skipped: number; bytes: number } {
    let indexed = 0;
    let skipped = 0;
    let bytes = 0;
    for (const root of roots) {
      this.walk(root, root, 0, signal, (fullPath, stat) => {
        if (indexed >= MAX_FILES_PER_RUN || signal.aborted) {
          skipped += 1;
          return;
        }
        const existing = this.findByPath(fullPath);
        const format = formatOf(nodePath.basename(fullPath));
        if (format === "other" || stat.size > MAX_FILE_BYTES) {
          skipped += 1;
          return;
        }
        const buffer = nodeFs.readFileSync(fullPath);
        const hash = contentHashOfUtf8(buffer.toString("utf8"));
        if (existing !== null && existing.contentHash === hash) {
          skipped += 1;
          return;
        }
        const text = decodeMaybeUtf8(buffer);
        const searchable = `${fullPath}\n${text.replace(/\s+/gu, " ").slice(0, 100_000)}`;
        const rowid = existing?.rowid ?? this.nextRowid();
        this.upsertEntry({
          rowid,
          root,
          path: fullPath,
          size: stat.size,
          modifiedAt: stat.mtime.toISOString(),
          contentHash: hash,
          format,
        });
        this.fts.index(rowid, searchable);
        indexed += 1;
        bytes += stat.size;
      });
    }
    return { indexed, skipped, bytes };
  }

  /** Remove entries under roots that are no longer granted. */
  pruneRoots(keepRoots: readonly string[]): number {
    const rows = this.db.prepare(`SELECT rowid, root FROM file_index`).all() as { rowid: number; root: string }[];
    const keep = new Set(keepRoots);
    let removed = 0;
    for (const row of rows) {
      if (!keep.has(row.root)) {
        this.fts.remove(Number(row.rowid));
        this.db.prepare(`DELETE FROM file_index WHERE rowid = ?`).run(row.rowid);
        removed += 1;
      }
    }
    return removed;
  }

  /**
   * Permission-filtered search. `allowedRoots` must be the caller's active
   * grants — the indexer refuses to return entries outside them.
   */
  search(query: WorkspaceQuery): readonly WorkspaceHit[] {
    const escaped = this.fts.search(query.text, query.maxHits * 4);
    const allowed = new Set(query.allowedRoots);
    const hits: WorkspaceHit[] = [];
    for (const hit of escaped) {
      const entry = this.findByRowid(hit.rowid);
      if (entry === null || !allowed.has(entry.root)) {
        continue;
      }
      const excerpt = this.excerptAround(entry.root, entry.path, query.text, query.maxExcerptChars);
      if (excerpt === null) {
        continue;
      }
      hits.push({
        path: entry.path,
        root: entry.root,
        score: hit.score,
        lineNo: excerpt.lineNo,
        excerpt: excerpt.text,
      });
      if (hits.length >= query.maxHits) {
        break;
      }
    }
    return hits;
  }

  /** Excerpts refused by the query-time containment check since this indexer was created. */
  excerptRefusals(): readonly ExcerptRefusal[] {
    return [...this.refusals];
  }

  stats(): IndexStats {
    const rows = this.db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM file_index`).get() as { n: number; bytes: number };
    const roots = (this.db.prepare(`SELECT DISTINCT root FROM file_index`).all() as { root: string }[]).map((row) => row.root);
    const meta = this.db.prepare(`SELECT value_json FROM settings WHERE key = 'workspace-index.last-run'`).get() as { value_json: string } | undefined;
    return {
      entries: Number(rows.n),
      bytesIndexed: Number(rows.bytes),
      roots,
      lastIndexedAt: meta === undefined ? null : String((JSON.parse(meta.value_json) as { at?: string }).at ?? ""),
    };
  }

  recordRun(at: string, indexed: number): void {
    this.db
      .prepare(
        `INSERT INTO settings (key, value_json) VALUES ('workspace-index.last-run', ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`,
      )
      .run(JSON.stringify({ at, indexed }));
  }

  private walk(dir: string, root: string, depth: number, signal: AbortSignal, visit: (path: string, stat: nodeFs.Stats) => void): void {
    if (signal.aborted || depth > 10) {
      return;
    }
    let entries: nodeFs.Dirent[];
    try {
      entries = nodeFs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (IGNORED.has(entry.name) || entry.name.startsWith(".")) {
        continue;
      }
      const full = nodePath.join(dir, entry.name);
      if (entry.isDirectory()) {
        this.walk(full, root, depth + 1, signal, visit);
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      try {
        visit(full, nodeFs.statSync(full));
      } catch {
        continue;
      }
    }
  }

  private findByPath(path: string): FileIndexEntry | null {
    const row = this.db.prepare(`SELECT rowid, root, path, size, modified_at, content_hash, format FROM file_index WHERE path = ?`).get(path) as
      | Record<string, unknown>
      | undefined;
    return row === undefined ? null : this.rowToEntry(row);
  }

  private findByRowid(rowid: number): FileIndexEntry | null {
    const row = this.db.prepare(`SELECT rowid, root, path, size, modified_at, content_hash, format FROM file_index WHERE rowid = ?`).get(rowid) as
      | Record<string, unknown>
      | undefined;
    return row === undefined ? null : this.rowToEntry(row);
  }

  private rowToEntry(row: Record<string, unknown>): FileIndexEntry {
    return {
      rowid: Number(row.rowid),
      root: String(row.root),
      path: String(row.path),
      size: Number(row.size),
      modifiedAt: String(row.modified_at),
      contentHash: String(row.content_hash),
      format: String(row.format),
    };
  }

  private upsertEntry(entry: FileIndexEntry): void {
    this.db
      .prepare(
        `INSERT INTO file_index (rowid, root, path, size, modified_at, content_hash, format)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(rowid) DO UPDATE SET root = excluded.root, path = excluded.path, size = excluded.size,
           modified_at = excluded.modified_at, content_hash = excluded.content_hash, format = excluded.format`,
      )
      .run(entry.rowid, entry.root, entry.path, entry.size, entry.modifiedAt, entry.contentHash, entry.format);
  }

  private nextRowid(): number {
    const row = this.db.prepare(`SELECT COALESCE(MAX(rowid), 0) + 1 AS next FROM file_index`).get() as { next: number };
    return Number(row.next);
  }

  /**
   * Extract a snippet around the first match from the CURRENT file.
   *
   * The indexed path may have been replaced since indexing (a file swapped
   * for a symlink pointing elsewhere), so containment is re-checked against
   * the entry's root BEFORE anything is read. An escape yields no excerpt and
   * is recorded in {@link excerptRefusals}.
   */
  private excerptAround(root: string, path: string, query: string, maxChars: number): { lineNo: number; text: string } | null {
    let realPath: string;
    try {
      realPath = realpathInside(defaultPathFs, root, path);
    } catch {
      this.recordRefusal(root, path, "path no longer resolves inside the indexed root");
      return null;
    }
    let text: string;
    try {
      const stat = nodeFs.statSync(realPath);
      if (stat.size > MAX_FILE_BYTES) {
        return null;
      }
      text = nodeFs.readFileSync(realPath, "utf8");
    } catch {
      return null;
    }
    const needle = firstToken(query);
    if (needle === null) {
      return null;
    }
    const lower = text.toLowerCase();
    const idx = lower.indexOf(needle.toLowerCase());
    if (idx < 0) {
      return null;
    }
    const before = text.slice(0, idx);
    const lineNo = (before.match(/\n/gu)?.length ?? 0) + 1;
    const start = Math.max(0, idx - Math.floor(maxChars / 3));
    const snippet = text.slice(start, start + maxChars).replace(/\s+/gu, " ").trim();
    return { lineNo, text: snippet };
  }

  private recordRefusal(root: string, path: string, reason: string): void {
    this.refusals.push({ root, path, reason });
    // Bounded: the refusal log is diagnostics, not an unbounded transcript.
    if (this.refusals.length > 100) {
      this.refusals.shift();
    }
  }
}

function decodeMaybeUtf8(buffer: Buffer): string {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.subarray(3).toString("utf8");
  }
  return buffer.toString("utf8");
}

function firstToken(query: string): string | null {
  const token = query.trim().split(/\s+/u)[0] ?? "";
  return token.length === 0 ? null : token;
}
