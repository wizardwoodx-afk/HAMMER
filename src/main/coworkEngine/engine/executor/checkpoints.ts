// Workspace checkpoints — bounded, content-addressed snapshots (Spec §4.2 C2).
/**
 * Before any world-mutating step, the executor snapshots the workspace files
 * that step might change. The Work pattern: the UI lists checkpoints
 * per run with one-click restore, which is what makes agents safe to let run.
 *
 * Candidate selection (the run never rescans the whole tree — the narrow
 * HostFs port cannot, and full scans are slow and host-dependent):
 * 1. the step's own target paths (from bound args, via
 *    {@link ./journal.collectTouchedPaths}), highest value first;
 * 2. everything the {@link WorkspaceJournal} recorded this run ("files
 *    modified since run start").
 *
 * Bounds (Spec §4.2): at most {@link ExecutorConfig.checkpointMaxFiles} files
 * (default 200) and {@link ExecutorConfig.checkpointMaxFileBytes} per file
 * (default 256KB); binaries are skipped (NUL-byte scan of the first 512
 * chars). Over-budget files are recorded as `skipped` with reasons — the
 * restore UI shows exactly what a checkpoint does NOT protect.
 *
 * Storage: each file body is written to the artifact store under
 * `checkpoints/<id>/<relpath>`, and a {@link CheckpointRecord} (with the
 * inline content map the store contract requires) is created via
 * {@link CheckpointStore.create}. Restore reads the inline content first and
 * falls back to the artifact ref — either store can serve.
 *
 * Security: every path is confined to the workspace root through
 * {@link confinePath} BEFORE any fs operation (CONVENTIONS §6). Restore
 * refuses to write outside the root even if a tampered record names such a
 * path.
 */

import type { PlanStep } from "../shared/plan";
import { contentFingerprint } from "../shared/json";
import type { CheckpointRecord } from "../shared/run";
import type { ArtifactStore, CheckpointStore } from "../storage/ports";
import type { HostFs } from "../host/types";
import { collectTouchedPaths } from "./journal";
import type { ExecutorConfig, ExecutorEvents } from "./types";

// ---------------------------------------------------------------------------
// Pure path helpers (no node:path — the core stays environment-free)
// ---------------------------------------------------------------------------

/**
 * Normalize a path lexically: unify separators to `/`, collapse duplicate
 * slashes, resolve `.` and `..` segments, strip trailing slashes. Relative
 * inputs stay relative (leading `..` segments are preserved — confinement
 * decisions happen in {@link confinePath}).
 *
 * @param p - raw path (POSIX or Windows separators).
 * @returns normalized path; `""` for empty/degenerate input.
 */
export function normalizePosixPath(p: string): string {
  const unified = p.replace(/\\/g, "/").trim();
  if (unified === "") return "";
  const absolute = unified.startsWith("/");
  const drive = /^[A-Za-z]:/.test(unified) ? unified.slice(0, 2) : "";
  const body = drive ? unified.slice(2) : absolute ? unified.slice(1) : unified;
  const out: string[] = [];
  for (const segment of body.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (out.length > 0 && out[out.length - 1] !== "..") out.pop();
      else if (!absolute && !drive) out.push("..");
      // Absolute paths cannot climb above their root — drop the segment.
      continue;
    }
    out.push(segment);
  }
  const joined = out.join("/");
  const prefix = drive ? `${drive}/` : absolute ? "/" : "";
  return prefix + joined;
}

/**
 * Join path segments with `/` after normalizing each. Empty segments are
 * dropped. The result is NOT re-normalized across segments (call
 * {@link normalizePosixPath} on the result when segments may contain `..`).
 *
 * @param parts - segments to join.
 * @returns joined path.
 */
export function joinPath(...parts: string[]): string {
  const kept = parts.map((part) => part.trim()).filter((part) => part !== "");
  if (kept.length === 0) return "";
  return normalizePosixPath(kept.join("/"));
}

/** Parent directory of a normalized path (`/a/b/c` → `/a/b`; `/a` → `/`). */
export function parentDir(p: string): string {
  const normalized = normalizePosixPath(p);
  if (normalized === "" || normalized === "/") return "/";
  const idx = normalized.lastIndexOf("/");
  if (idx <= 0) return "/";
  return normalized.slice(0, idx);
}

/**
 * Confine a path inside a root directory — the resolveWithin-style guard
 * every workspace fs operation must pass (CONVENTIONS §6).
 *
 * Rules:
 * - separators unified, `.`/`..` resolved lexically;
 * - absolute inputs must already live under `root` (after normalization);
 * - relative inputs are joined onto `root`;
 * - any resolution that escapes `root` yields `null` — callers treat that as
 *   a denied operation, never as a best-effort path.
 *
 * Comparison is case-SENSITIVE: hosts pass canonical roots; a case-insensitive
 * host fs is handled by the shell adapter, not by path string games.
 *
 * @param root - absolute workspace root.
 * @param p - candidate path (relative or absolute).
 * @returns the confined absolute path, or `null` when it escapes.
 *
 * @example
 * ```ts
 * confinePath("/w", "src/a.ts");     // "/w/src/a.ts"
 * confinePath("/w", "../etc/passwd"); // null
 * confinePath("/w", "/etc/passwd");   // null
 * ```
 */
export function confinePath(root: string, p: string): string | null {
  const rootNorm = normalizePosixPath(root);
  if (rootNorm === "" || !rootNorm.startsWith("/")) return null;

  const candidate = normalizePosixPath(p);
  if (candidate === "") return rootNorm;

  const isAbsolute = candidate.startsWith("/") || /^[A-Za-z]:/.test(candidate);
  const resolved = isAbsolute
    ? candidate
    : normalizePosixPath(`${rootNorm}/${candidate}`);

  if (resolved === rootNorm) return rootNorm;
  if (resolved.startsWith(`${rootNorm}/`)) return resolved;
  return null;
}

/**
 * Inverse of {@link confinePath}: express an in-root path as workspace-relative
 * (the record format `CheckpointRecord.files[].path` requires). Returns `null`
 * when the path escapes the root, `""` when it IS the root.
 *
 * @param root - absolute workspace root.
 * @param p - candidate path (relative or absolute, in-root expected).
 * @returns the relative path, or null when it escapes.
 *
 * @example
 * ```ts
 * relativeToRoot("/w", "/w/src/a.ts"); // "src/a.ts"
 * relativeToRoot("/w", "/etc/passwd"); // null
 * ```
 */
export function relativeToRoot(root: string, p: string): string | null {
  const confined = confinePath(root, p);
  if (confined === null) return null;
  const rootNorm = normalizePosixPath(root);
  if (confined === rootNorm) return "";
  return confined.slice(rootNorm.length + 1);
}

// ---------------------------------------------------------------------------
// IO bundle + results
// ---------------------------------------------------------------------------

/** Host/storage/event capabilities each CheckpointManager call needs. */
export interface CheckpointIo {
  fs: HostFs;
  checkpoints: CheckpointStore;
  artifacts: ArtifactStore;
  events: ExecutorEvents;
  /** ISO clock for record timestamps. */
  clock: () => string;
  /** Bounds (max files / max bytes per file / read cap). */
  config: ExecutorConfig;
  /** The run's touched-paths journal as a list callback (workspace-relative). */
  journalPaths: () => string[];
}

/** Outcome of {@link CheckpointManager.snapshotBefore}. */
export interface CheckpointSnapshotResult {
  checkpointId: string;
  /** Files captured (path is workspace-relative). */
  files: Array<{ path: string; hash: string; bytes: number }>;
  /** Candidates not captured, with machine-readable reasons. */
  skipped: Array<{ path: string; reason: "escape" | "missing" | "not_file" | "too_large" | "binary" | "read_error" | "budget" }>;
  /** Artifact-store prefix holding the file bodies. */
  storeRef: string;
  /** True when nothing needed snapshotting (empty checkpoint is a no-op). */
  empty: boolean;
}

/** Outcome of {@link CheckpointManager.restore}. */
export interface CheckpointRestoreResult {
  ok: boolean;
  checkpointId: string;
  filesRestored: number;
  /** Files that could not be restored, with reasons. */
  skipped: Array<{ path: string; reason: "escape" | "missing_content" | "write_error" }>;
  error?: string;
}

/** Drift report from {@link CheckpointManager.verify} (pre-restore check). */
export interface CheckpointVerifyResult {
  checkpointId: string;
  /** True when every captured file still matches the snapshot exactly. */
  clean: boolean;
  rows: Array<{
    path: string;
    status: "clean" | "missing" | "size_changed" | "hash_changed" | "escape" | "read_error";
    /** Current size when the file exists (bytes). */
    bytes?: number;
  }>;
}

/** Constructor options for {@link CheckpointManager}. */
export interface CheckpointManagerOptions {
  runId: string;
  workspaceRoot: string;
  /** Factory for checkpoint ids (runtime injects `opaqueId`-style ids). */
  newId: () => string;
  /** Content digest for file hashes (default: stable FNV fingerprint). */
  digest?: (content: string) => string;
}

// ---------------------------------------------------------------------------
// Manager
// ---------------------------------------------------------------------------

/**
 * Creates, lists and restores workspace snapshots for one run.
 *
 * One manager per run (the runner constructs it from deps). All methods take
 * an {@link CheckpointIo} bundle so the host adapters can be swapped per call
 * in tests; the manager itself is stateless besides identity + id factory.
 */
export class CheckpointManager {
  public readonly runId: string;
  private readonly workspaceRoot: string;
  private readonly newId: () => string;
  private readonly digest: (content: string) => string;

  constructor(options: CheckpointManagerOptions) {
    this.runId = options.runId;
    this.workspaceRoot = normalizePosixPath(options.workspaceRoot);
    this.newId = options.newId;
    this.digest = options.digest ?? ((content: string) => contentFingerprint(content));
  }

  /**
   * Snapshot the files a mutating step is about to touch.
   *
   * The snapshot happens BEFORE execution (Spec §4.2); an empty candidate set
   * short-circuits to an `empty` result WITHOUT creating a store record —
   * no checkpoint spam for steps that cannot change files.
   *
   * @param step - the step about to execute (its arg paths head the candidate
   *   list).
   * @param io - host/storage/event bundle.
   * @returns the snapshot result (ids, file rows, skipped reasons).
   */
  async snapshotBefore(step: PlanStep, io: CheckpointIo): Promise<CheckpointSnapshotResult> {
    const candidates = this.collectCandidates(step, io);
    if (candidates.length === 0) {
      return { checkpointId: "", files: [], skipped: [], storeRef: "", empty: true };
    }

    const checkpointId = this.newId();
    const storeRef = `checkpoints/${checkpointId}`;
    const files: Array<{ path: string; hash: string; bytes: number }> = [];
    const skipped: CheckpointSnapshotResult["skipped"] = [];
    const content: Record<string, string> = {};

    for (const candidate of candidates) {
      if (files.length >= io.config.checkpointMaxFiles) {
        skipped.push({ path: candidate, reason: "budget" });
        continue;
      }
      // Records store workspace-RELATIVE paths (CheckpointRecord contract);
      // journal entries may be absolute — canonicalize, rejecting escapes.
      const relative = relativeToRoot(this.workspaceRoot, candidate);
      if (relative === null || relative === "") {
        skipped.push({ path: candidate, reason: "escape" });
        continue;
      }
      const captured = await this.captureOne(relative, io);
      if ("reason" in captured) {
        skipped.push({ path: relative, reason: captured.reason });
        continue;
      }
      files.push({ path: relative, hash: this.digest(captured.content), bytes: captured.bytes });
      content[relative] = captured.content;
    }

    if (files.length === 0) {
      // Nothing capturable (all candidates missing/oversized/binary): still
      // record an empty checkpoint so the UI timeline shows the attempt —
      // restore of an empty checkpoint is a documented no-op.
      await this.persist(checkpointId, step, files, content, storeRef, io);
      return { checkpointId, files, skipped, storeRef, empty: true };
    }

    // Persist every body to the artifact store BEFORE creating the record:
    // a record whose bodies are missing is worse than no record at all
    // (restore falls back to inline content, but artifact bodies are the
    // primary source for large sets).
    for (const [relative, body] of Object.entries(content)) {
      try {
        await io.artifacts.write(this.runId, `${storeRef}/${relative}`, body);
      } catch {
        // Inline content in the record still serves restore; the skipped
        // list stays truthful because the file WAS captured.
      }
    }

    await this.persist(checkpointId, step, files, content, storeRef, io);
    await io.events["checkpoint.created"]({
      checkpointId,
      stepId: step.id,
      files: files.length,
      storeRef,
      label: checkpointLabel(step),
    });

    return { checkpointId, files, skipped, storeRef, empty: false };
  }

  /**
   * Restore a checkpoint: write every captured file back into the workspace
   * (creating parent directories), refusing any path outside the root.
   *
   * @param checkpointId - the snapshot to restore.
   * @param io - host/storage/event bundle.
   * @returns restore outcome with per-file skip reasons.
   */
  async restore(checkpointId: string, io: CheckpointIo): Promise<CheckpointRestoreResult> {
    const record = await io.checkpoints.get(checkpointId);
    if (!record) {
      return { ok: false, checkpointId, filesRestored: 0, skipped: [], error: "checkpoint not found" };
    }

    const skipped: CheckpointRestoreResult["skipped"] = [];
    let filesRestored = 0;

    for (const file of record.files) {
      const absolute = confinePath(this.workspaceRoot, file.path);
      if (absolute === null) {
        skipped.push({ path: file.path, reason: "escape" });
        continue;
      }
      const body = await this.bodyFor(record, file.path, io);
      if (body === null) {
        skipped.push({ path: file.path, reason: "missing_content" });
        continue;
      }
      const parent = parentDir(absolute);
      if (parent !== "/" && parent !== this.workspaceRoot) {
        const made = await io.fs.mkdir(parent, { recursive: true });
        if (!made.ok) {
          skipped.push({ path: file.path, reason: "write_error" });
          continue;
        }
      }
      const written = await io.fs.writeFile(absolute, body);
      if (!written.ok) {
        skipped.push({ path: file.path, reason: "write_error" });
        continue;
      }
      filesRestored += 1;
    }

    await io.events["checkpoint.restored"]({ checkpointId, filesRestored });
    return { ok: skipped.length === 0, checkpointId, filesRestored, skipped };
  }

  /**
   * Latest checkpoint for the run (optionally filtered to one step) — the
   * one-click-restore list head. Returns `null` when none exist.
   *
   * @param stepId - optional step filter.
   * @param store - the checkpoint store to query.
   */
  async latestFor(store: CheckpointStore, stepId?: string): Promise<CheckpointRecord | null> {
    const all = await store.listByRun(this.runId);
    const filtered = stepId ? all.filter((c) => c.stepId === stepId) : all;
    return filtered.length > 0 ? filtered[filtered.length - 1] ?? null : null;
  }

  /**
   * Convenience one-click restore (Spec §4.2): restore the latest checkpoint
   * for the run, optionally scoped to one step. Emits `checkpoint.restored`
   * through the manager's own restore path.
   *
   * @param io - host/storage/event bundle.
   * @param stepId - optional step scope for the "latest" lookup.
   * @returns the restore result; `ok: false` when no checkpoint exists.
   */
  async restoreLatest(io: CheckpointIo, stepId?: string): Promise<CheckpointRestoreResult> {
    const latest = await this.latestFor(io.checkpoints, stepId);
    if (!latest) {
      return { ok: false, checkpointId: "", filesRestored: 0, skipped: [], error: "no checkpoint found" };
    }
    return this.restore(latest.id, io);
  }

  /**
   * Verify a checkpoint against the CURRENT workspace — the pre-restore
   * drift report ("what changed since the snapshot?"). For every captured
   * file: missing, size-changed, or hash-changed rows are reported; files
   * matching the snapshot hash are `clean`. Never writes anything.
   *
   * @param record - the checkpoint record to verify (from the store).
   * @param io - host/storage bundle (fs + digest bounds).
   * @returns per-file drift rows plus a `clean` flag.
   */
  async verify(
    record: CheckpointRecord & { content: Record<string, string> },
    io: CheckpointIo,
  ): Promise<CheckpointVerifyResult> {
    const rows: CheckpointVerifyResult["rows"] = [];
    for (const file of record.files) {
      const absolute = confinePath(this.workspaceRoot, file.path);
      if (absolute === null) {
        rows.push({ path: file.path, status: "escape" });
        continue;
      }
      const stat = await io.fs.stat(absolute);
      if (stat === null || stat.kind !== "file") {
        rows.push({ path: file.path, status: "missing" });
        continue;
      }
      if (stat.bytes !== file.bytes) {
        rows.push({ path: file.path, status: "size_changed", bytes: stat.bytes });
        continue;
      }
      const read = await io.fs.readFile(absolute, { maxBytes: io.config.checkpointMaxFileBytes + 1 });
      if (!read.ok) {
        rows.push({ path: file.path, status: "read_error" });
        continue;
      }
      rows.push({
        path: file.path,
        status: this.digest(read.content) === file.hash ? "clean" : "hash_changed",
        bytes: stat.bytes,
      });
    }
    return { checkpointId: record.id, rows, clean: rows.every((r) => r.status === "clean") };
  }

  // -- internals -----------------------------------------------------------

  /**
   * Candidate paths for a step snapshot: the step's own arg paths first
   * (they are about to change), then the journal's run-wide touched set.
   * Deduplicated, order-stable.
   */
  private collectCandidates(step: PlanStep, io: CheckpointIo): string[] {
    const ordered = new Set<string>();
    for (const path of collectTouchedPaths(step.action, step.args, null)) {
      ordered.add(normalizePosixPath(path));
    }
    for (const path of io.journalPaths()) {
      const normalized = normalizePosixPath(path);
      if (normalized) ordered.add(normalized);
    }
    return [...ordered].filter((p) => p !== "");
  }

  /** Read one candidate file within bounds; capture or skip with a reason. */
  private async captureOne(
    relative: string,
    io: CheckpointIo,
  ): Promise<{ content: string; bytes: number } | { reason: CheckpointSnapshotResult["skipped"][number]["reason"] }> {
    const absolute = confinePath(this.workspaceRoot, relative);
    if (absolute === null) return { reason: "escape" };

    const stat = await io.fs.stat(absolute);
    if (stat === null) return { reason: "missing" };
    if (stat.kind !== "file") return { reason: "not_file" };
    if (stat.bytes > io.config.checkpointMaxFileBytes) return { reason: "too_large" };

    const read = await io.fs.readFile(absolute, { maxBytes: io.config.checkpointMaxFileBytes + 1 });
    if (!read.ok) return { reason: "read_error" };
    if (looksBinary(read.content)) return { reason: "binary" };
    return { content: read.content, bytes: read.bytes };
  }

  /** Persist the record through the checkpoint store (idempotent upsert). */
  private async persist(
    checkpointId: string,
    step: PlanStep,
    files: CheckpointSnapshotResult["files"],
    content: Record<string, string>,
    storeRef: string,
    io: CheckpointIo,
  ): Promise<void> {
    const record: CheckpointRecord & { content: Record<string, string> } = {
      id: checkpointId,
      runId: this.runId,
      stepId: step.id,
      at: io.clock(),
      files: files.map((f) => ({ ...f })),
      storeRef,
      label: checkpointLabel(step),
      content,
    };
    await io.checkpoints.create(record);
  }

  /** Resolve a file body: inline record content first, artifact store second. */
  private async bodyFor(
    record: CheckpointRecord & { content: Record<string, string> },
    relative: string,
    io: CheckpointIo,
  ): Promise<string | null> {
    const inline = record.content[relative];
    if (typeof inline === "string") return inline;
    const artifact = await io.artifacts.read(`${this.runId}/${record.storeRef}/${relative}`);
    return artifact ? artifact.content : null;
  }
}

/**
 * Binary-content heuristic: a NUL byte anywhere in the first 512 characters
 * marks the file as non-textual (Spec §4.2 snapshot bounds). Content arrives
 * as a UTF-8 decoded string through `HostFs.readFile`; a binary file's NULs
 * survive decoding as `\u0000`.
 *
 * @param content - decoded file content.
 * @returns true when the content looks binary.
 */
export function looksBinary(content: string): boolean {
  const scan = content.slice(0, 512);
  for (let i = 0; i < scan.length; i++) {
    if (scan.charCodeAt(i) === 0) return true;
  }
  return false;
}

/** Human label for a checkpoint: `before s3 (fs.patch)`. */
function checkpointLabel(step: PlanStep): string {
  return `before ${step.id} (${step.action})`;
}

/**
 * One-line human summary of a snapshot result for the trace console:
 * `ckpt-000001 · 3 files, 2 skipped (too_large, binary) · before s3 (fs.patch)`.
 * Skipped reasons are summarized by kind with counts.
 *
 * @param result - a snapshot result from {@link CheckpointManager.snapshotBefore}.
 * @returns compact single-line summary.
 */
export function snapshotSummaryLine(result: CheckpointSnapshotResult): string {
  if (result.empty && result.files.length === 0 && result.skipped.length === 0) {
    return "checkpoint: nothing to capture";
  }
  const skipKinds = new Map<string, number>();
  for (const skip of result.skipped) {
    skipKinds.set(skip.reason, (skipKinds.get(skip.reason) ?? 0) + 1);
  }
  const skipSummary =
    skipKinds.size > 0
      ? `, ${result.skipped.length} skipped (${[...skipKinds.entries()].map(([kind, n]) => `${kind}×${n}`).join(", ")})`
      : "";
  return `checkpoint ${result.checkpointId} · ${result.files.length} files${skipSummary}`;
}

/**
 * Chronological checkpoint list for the restore UI (Spec §4.2 "the UI lists
 * checkpoints per run") — sorts the store's list by `at` ascending, breaking
 * ties by id so the order is stable across stores.
 *
 * @param store - the checkpoint store to query.
 * @param runId - the run whose checkpoints are listed.
 * @returns records oldest-first (the restore timeline order).
 */
export async function listCheckpointsChronological(
  store: CheckpointStore,
  runId: string,
): Promise<Array<CheckpointRecord & { content: Record<string, string> }>> {
  const all = await store.listByRun(runId);
  return [...all].sort((a, b) => (a.at === b.at ? (a.id < b.id ? -1 : 1) : a.at < b.at ? -1 : 1));
}
