// Workspace journal — the per-run touched-paths ledger used by checkpointing.
/**
 * The WorkspaceJournal tracks which workspace files the executor has touched
 * (or intends to touch) during a run.
 *
 * WHY it exists (Spec §4.2 C2): checkpoints snapshot "the workspace files
 * modified since run start". The engine never rescans the whole tree (slow,
 * host-dependent, and unavailable through the narrow `HostFs` port), so the
 * executor maintains the candidate set itself: every step that writes files
 * records the target paths here, and {@link ./checkpoints.CheckpointManager}
 * unions the journal with the current step's own arg paths before snapshotting.
 *
 * The port is deliberately tiny — the runtime may swap in a persistent
 * implementation (e.g. backed by `notes.md` fragments or a store table) for
 * crash-safe resume; the in-memory default lives here.
 */

import type { ToolResult } from "../shared/tool";

// ---------------------------------------------------------------------------
// Port
// ---------------------------------------------------------------------------

/**
 * Records workspace paths a run has touched (or is about to touch).
 *
 * Contract:
 * - `record` is idempotent per normalized path; calling it twice is a no-op.
 * - Paths may be workspace-relative (`src/a.ts`) or absolute-inside-root;
 *   implementations normalize but do NOT confine — confinement to the
 *   workspace root happens at use time via
 *   {@link ./checkpoints.confinePath | confinePath} (deny-by-default stays at
 *   the fs boundary, not at the journal).
 * - `list` returns a stable, deduplicated order (insertion order preserved).
 */
export interface WorkspaceJournal {
  /** Record one path as touched. Normalized + deduplicated. */
  record(path: string): void;
  /** Record many paths at once (convenience for step results). */
  recordMany(paths: Iterable<string>): void;
  /** All touched paths, deduplicated, in first-recorded order. */
  list(): string[];
  /** Number of distinct recorded paths. */
  size(): number;
  /** Clear the journal (used by tests and by explicit restore flows). */
  reset(): void;
}

// ---------------------------------------------------------------------------
// In-memory implementation
// ---------------------------------------------------------------------------

/**
 * Default {@link WorkspaceJournal} — a `Set` with insertion-order iteration.
 *
 * Good for a single process lifetime. Resume flows that restart the process
 * should rebuild the journal from the event log projection
 * (`projection.projectState(...).touchedPaths`) before continuing a run.
 */
export class InMemoryWorkspaceJournal implements WorkspaceJournal {
  private readonly paths = new Set<string>();

  record(path: string): void {
    const normalized = normalizeJournalPath(path);
    if (normalized) this.paths.add(normalized);
  }

  recordMany(paths: Iterable<string>): void {
    for (const p of paths) this.record(p);
  }

  list(): string[] {
    return [...this.paths];
  }

  size(): number {
    return this.paths.size;
  }

  reset(): void {
    this.paths.clear();
  }
}

/**
 * Normalize a path for journaling: strip `./` prefixes, collapse duplicate
 * slashes, drop trailing slashes, and reject empty results. Backslashes are
 * treated as separators too (Windows-hosted workspaces) so the same logical
 * path from different tools deduplicates to one entry.
 *
 * @param path - raw path from tool args or tool result meta.
 * @returns normalized path, or `""` when nothing recordable remains.
 */
export function normalizeJournalPath(path: string): string {
  const unified = path.replace(/\\/g, "/");
  const collapsed = unified.replace(/\/{2,}/g, "/");
  let out = collapsed;
  while (out.startsWith("./")) out = out.slice(2);
  while (out.endsWith("/") && out.length > 1) out = out.slice(0, -1);
  return out.trim();
}

// ---------------------------------------------------------------------------
// Touched-path collection from steps
// ---------------------------------------------------------------------------

/**
 * Metadata keys (on `ToolResult.meta`) that tools may use to report the paths they
 * touched. The executor prefers tool-reported paths — tools know what they
 * actually wrote — and falls back to scanning well-known arg keys.
 */
const META_PATH_KEYS = ["touchedPaths", "writtenPaths", "changedPaths", "paths"] as const;

/**
 * Arg keys inspected when a tool result carries no path metadata. Covers the
 * built-in families (`fs.*`, `git.*`, `shell.*`) and common MCP shapes.
 */
const ARG_PATH_KEYS = ["path", "target", "dest", "destination", "file", "filePath"] as const;
const ARG_PATH_LIST_KEYS = ["paths", "files", "targets"] as const;

/**
 * Collect the workspace paths a step touched, for journaling and checkpoint
 * candidate selection.
 *
 * Precedence (Spec §4.2 + F2 tool contract):
 * 1. `toolResult.meta.touchedPaths` (or sibling keys) — the tool's own report,
 *    trusted because tools are the only component that knows what they wrote.
 *    Both `string[]` and `Array<{path}>` shapes are accepted.
 * 2. Well-known arg keys (`path`, `target`, `dest`, `file`, plus `paths` /
 *    `files` arrays) — for tools that do not report meta.
 * 3. Nothing for read-only actions (`fs.read`, `fs.list`, `explore.*`) —
 *    reading is not touching.
 *
 * Values that are not strings (or arrays of strings / {path} objects) are
 * ignored; non-string junk never reaches the journal.
 *
 * @param action - the step action (tool name), used for the read-only filter.
 * @param args - the bound step args.
 * @param toolResult - the tool result, if the tool already ran (null while
 *   collecting *candidate* paths before execution — then only args are used).
 * @returns normalized, deduplicated paths (relative or absolute — callers
 *   confine before any fs operation).
 */
export function collectTouchedPaths(
  action: string,
  args: Readonly<Record<string, unknown>>,
  toolResult: ToolResult<unknown> | null,
): string[] {
  const out = new Set<string>();

  // Read-only actions never touch the workspace by construction.
  if (isReadOnlyAction(action)) return [];

  // 1. Tool-reported meta paths.
  const meta = toolResult?.meta;
  if (meta !== undefined) {
    for (const key of META_PATH_KEYS) {
      const value = meta[key];
      if (Array.isArray(value)) {
        for (const item of value) {
          if (typeof item === "string") {
            addIfRecordable(out, item);
          } else if (isPathLikeObject(item)) {
            addIfRecordable(out, item.path);
          }
        }
      }
    }
    if (out.size > 0) return [...out]; // meta wins; do not double from args
  }

  // 2. Well-known arg keys.
  for (const key of ARG_PATH_KEYS) {
    const value = args[key];
    if (typeof value === "string") addIfRecordable(out, value);
  }
  for (const key of ARG_PATH_LIST_KEYS) {
    const value = args[key];
    if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === "string") addIfRecordable(out, item);
      }
    }
  }
  return [...out];
}

/** Action prefixes that cannot mutate the workspace — excluded from journals. */
const READ_ONLY_ACTION_PREFIXES = ["fs.read", "fs.list", "fs.stat", "fs.glob", "fs.grep", "explore."] as const;

/** True when the action is known to be side-effect free on the workspace. */
function isReadOnlyAction(action: string): boolean {
  return READ_ONLY_ACTION_PREFIXES.some((prefix) => action === prefix || action.startsWith(prefix));
}

/** Narrow an unknown array item to a `{ path: string }`-like meta entry. */
function isPathLikeObject(value: unknown): value is { path: string } {
  if (value === null || typeof value !== "object") return false;
  // SAFETY: non-null object — record view for the single field check.
  return typeof (value as Record<string, unknown>)["path"] === "string";
}

/** Add a path to the set after normalization; skips empties. */
function addIfRecordable(out: Set<string>, path: string): void {
  const normalized = normalizeJournalPath(path);
  if (normalized) out.add(normalized);
}
