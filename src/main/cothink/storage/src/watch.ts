/**
 * Search index synchronization: watches granted roots (when the platform
 * provides events; poll fallback elsewhere) and applies incremental
 * updates to the workspace file index. Two-layer freshness: fs events for
 * immediacy, periodic rescan for correctness.
 */

import * as nodeFs from "node:fs";
import * as nodePath from "node:path";
import { contentHashOfUtf8, nowIso } from "@co-think/contracts";
import type { WorkspaceIndexer } from "./indexer.js";
import type { SqliteDatabase } from "./db.js";

export type ChangeKind = "added" | "modified" | "removed";

export interface FileChange {
  readonly kind: ChangeKind;
  readonly path: string;
  readonly root: string;
  readonly at: string;
}

export type ChangeHandler = (changes: readonly FileChange[]) => void;

export interface WatchOptions {
  readonly pollIntervalMs: number;
  readonly debounceMs: number;
  readonly maxBatchSize: number;
}

export const DEFAULT_WATCH_OPTIONS: WatchOptions = {
  pollIntervalMs: 15_000,
  debounceMs: 500,
  maxBatchSize: 500,
};

interface FileStamp {
  readonly mtimeMs: number;
  readonly size: number;
  readonly hash: string | null;
}

/**
 * Poll-based watcher: snapshots each root's file list + mtimes, diffs
 * against the previous snapshot, and reports bounded batches. Deterministic
 * across platforms (fs.watch is not).
 */
export class WorkspaceWatcher {
  private readonly indexer: WorkspaceIndexer;
  private readonly db: SqliteDatabase;
  private readonly options: WatchOptions;
  private readonly onChange?: ChangeHandler;
  private stamps = new Map<string, FileStamp>();
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private roots: readonly string[] = [];

  constructor(indexer: WorkspaceIndexer, db: SqliteDatabase, options: Partial<WatchOptions> = {}, onChange?: ChangeHandler) {
    this.indexer = indexer;
    this.db = db;
    this.options = { ...DEFAULT_WATCH_OPTIONS, ...options };
    this.onChange = onChange;
  }

  /** Begin watching these roots (replaces previous set). */
  watch(roots: readonly string[]): void {
    this.roots = [...roots];
    if (this.timer !== null) {
      clearInterval(this.timer);
    }
    // Prime the snapshot without emitting changes.
    this.stamps = this.snapshot();
    this.timer = setInterval(() => void this.poll(), this.options.pollIntervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** One manual poll (also used by the horizon scheduler job). */
  async poll(): Promise<readonly FileChange[]> {
    if (this.running) {
      return [];
    }
    this.running = true;
    try {
      const next = this.snapshot();
      const changes = this.diff(this.stamps, next);
      this.stamps = next;
      // Apply to the index: added/modified reindex, removed delete.
      const signal = new AbortController().signal;
      const modifiedRoots = new Set(changes.map((change) => change.root));
      if (modifiedRoots.size > 0 && changes.length <= this.options.maxBatchSize) {
        this.indexer.reindexRoots([...modifiedRoots], signal);
        for (const change of changes) {
          if (change.kind === "removed") {
            this.removeIndexed(change.path);
          }
        }
      } else {
        // Too many changes at once: full rescan of all roots.
        this.indexer.reindexRoots(this.roots, signal);
      }
      if (changes.length > 0) {
        this.recordChanges(changes);
        this.onChange?.(changes);
      }
      return changes;
    } finally {
      this.running = false;
    }
  }

  watchedRoots(): readonly string[] {
    return [...this.roots];
  }

  private snapshot(): Map<string, FileStamp> {
    const out = new Map<string, FileStamp>();
    const indexable = (name: string): boolean => {
      if (name.startsWith(".") || name === "node_modules" || name === ".cowork-staging" || name === ".cowork-backups" || name === ".cowork-capsules" || name === ".git") {
        return false;
      }
      return true;
    };
    const walk = (dir: string, root: string, depth: number): void => {
      if (depth > 8) {
        return;
      }
      let entries: nodeFs.Dirent[];
      try {
        entries = nodeFs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (!indexable(entry.name)) {
          continue;
        }
        const full = nodePath.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full, root, depth + 1);
          continue;
        }
        if (!entry.isFile()) {
          continue;
        }
        try {
          const stat = nodeFs.statSync(full);
          if (stat.size > 1_048_576) {
            out.set(full, { mtimeMs: stat.mtimeMs, size: stat.size, hash: null });
            continue;
          }
          const hash = contentHashOfUtf8(nodeFs.readFileSync(full, "utf8"));
          out.set(full, { mtimeMs: stat.mtimeMs, size: stat.size, hash });
        } catch {
          // unreadable: skip
        }
      }
    };
    for (const root of this.roots) {
      walk(root, root, 0);
    }
    return out;
  }

  private diff(before: ReadonlyMap<string, FileStamp>, after: ReadonlyMap<string, FileStamp>): readonly FileChange[] {
    const changes: FileChange[] = [];
    const at = nowIso();
    const rootOf = (path: string): string => this.roots.find((root) => path.startsWith(root)) ?? this.roots[0] ?? "";
    for (const [path, stamp] of after) {
      const prev = before.get(path);
      if (prev === undefined) {
        changes.push({ kind: "added", path, root: rootOf(path), at });
        continue;
      }
      if (prev.size !== stamp.size || prev.mtimeMs !== stamp.mtimeMs || (prev.hash !== null && stamp.hash !== null && prev.hash !== stamp.hash)) {
        changes.push({ kind: "modified", path, root: rootOf(path), at });
      }
    }
    for (const path of before.keys()) {
      if (!after.has(path)) {
        changes.push({ kind: "removed", path, root: rootOf(path), at });
      }
    }
    return changes.slice(0, this.options.maxBatchSize * 4);
  }

  private removeIndexed(path: string): void {
    const row = this.db.prepare(`SELECT rowid FROM file_index WHERE path = ?`).get(path) as { rowid: number } | undefined;
    if (row !== undefined) {
      this.db.prepare(`DELETE FROM file_index WHERE rowid = ?`).run(row.rowid);
      this.db.prepare(`DELETE FROM file_fts WHERE rowid = ?`).run(row.rowid);
    }
  }

  private recordChanges(changes: readonly FileChange[]): void {
    const insert = this.db.prepare(
      `INSERT INTO settings (key, value_json) VALUES ('workspace-watch:latest', ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`,
    );
    insert.run(JSON.stringify({ at: nowIso(), count: changes.length, sample: changes.slice(0, 20) }));
  }
}

/**
 * Change-driven context invalidation: when a file that fed a run's context
 * changes, the next step must re-read it rather than trust stale excerpts.
 * This service answers "which context items are stale now?".
 */

export interface ContextInvalidation {
  readonly path: string;
  readonly change: ChangeKind;
  readonly affectedSteps: readonly string[];
}

export class ContextFreshnessTracker {
  private readonly sources = new Map<string, { readonly paths: readonly string[]; readonly stepIds: readonly string[]; readonly recordedHashes: Readonly<Record<string, string>> }>();

  /** Register which files fed which steps (called on observation). */
  record(stepIds: readonly string[], files: readonly { path: string; hash: string }[]): void {
    const paths = files.map((file) => file.path);
    const recordedHashes: Record<string, string> = {};
    for (const file of files) {
      recordedHashes[file.path] = file.hash;
    }
    this.sources.set(`${stepIds.join("+")}|${paths.join("|")}`, { paths, stepIds, recordedHashes });
  }

  /** Given current file changes, report stale step contexts. */
  invalidate(changes: readonly FileChange[]): readonly ContextInvalidation[] {
    const out: ContextInvalidation[] = [];
    for (const change of changes) {
      if (change.kind === "added") {
        continue;
      }
      for (const source of this.sources.values()) {
        if (!source.paths.includes(change.path)) {
          continue;
        }
        let stale = change.kind === "removed";
        if (!stale) {
          try {
            const stat = nodeFs.statSync(change.path);
            if (stat.size <= 1_048_576) {
              const hash = contentHashOfUtf8(nodeFs.readFileSync(change.path, "utf8"));
              stale = hash !== source.recordedHashes[change.path];
            } else {
              stale = true;
            }
          } catch {
            stale = true;
          }
        }
        if (stale) {
          out.push({ path: change.path, change: change.kind, affectedSteps: source.stepIds });
        }
      }
    }
    return out;
  }
}
