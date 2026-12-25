/**
 * Staged file writer (blueprint §5.2, CW-012).
 *
 * All local mutations flow through this class:
 *  1. `stage` writes the new content into a hidden staging directory on the
 *     SAME filesystem as the target (so rename is atomic).
 *  2. `preview` computes a unified diff and records the original content
 *     hash — this snapshot is what the approval digest binds to.
 *  3. `commit` re-verifies the original hash (stale-file detection), fsyncs,
 *     backs up the original, then atomically renames the staged file over
 *     the target.
 *  4. `undo` restores the backup, refusing to clobber later user edits.
 */

import * as nodeFs from "node:fs";
import * as nodePath from "node:path";
import { CoWorkError, contentHashOfUtf8 } from "@co-think/contracts";
import { STAGING_DIR_NAME, BACKUP_DIR_NAME } from "@co-think/policy";
import { formatUnifiedDiff, splitLines, diffStats } from "./diff.js";
import type { ScopedFs } from "./fs-capability.js";

export interface StagedWrite {
  readonly actionId: string;
  readonly targetPath: string;
  readonly root: string;
  readonly originalExists: boolean;
  readonly originalHash: string | null;
  readonly originalBytes: number;
  readonly newContent: string;
  readonly newHash: string;
  readonly newBytes: number;
  readonly diffText: string;
  readonly diffStats: { additions: number; deletions: number };
  readonly stagedPath: string;
  readonly stagedAt: string;
}

export interface CommitResult {
  readonly targetPath: string;
  readonly committedHash: string;
  readonly backupPath: string | null;
  readonly bytes: number;
  readonly committedAt: string;
}

export interface UndoRecord {
  readonly actionId: string;
  readonly targetPath: string;
  readonly backupPath: string | null;
  readonly originalHash: string | null;
  /** Content hash this action last wrote; undo refuses to clobber anything else. */
  readonly committedHash: string | null;
  readonly undoneAt: string | null;
}

export class StaleTargetError extends CoWorkError {
  constructor(targetName: string, expectedHash: string, actualHash: string) {
    super({
      code: "tool/target-changed",
      message: `target changed since preview: expected ${expectedHash.slice(0, 12)}… got ${actualHash.slice(0, 12)}…`,
      userSafeMessage: `The file ${targetName} changed since it was previewed. Please review the new diff and approve again.`,
      details: { expectedHash, actualHash },
    });
    this.name = "StaleTargetError";
  }
}

export class StagedWriter {
  private readonly fs: ScopedFs;
  private readonly staged = new Map<string, StagedWrite>();
  private readonly undoLog = new Map<string, UndoRecord>();

  constructor(fs: ScopedFs) {
    this.fs = fs;
  }

  /**
   * Stage new content for a target. The staged file lives in
   * `<root>/.cowork-staging/<actionId>.tmp` on the same volume.
   */
  stage(input: {
    actionId: string;
    targetPath: string;
    newContent: string;
    at: string;
  }): StagedWrite {
    const operation = nodeFs.existsSync(input.targetPath) ? "edit" : "create";
    const checked = this.fs.checkAllowMissing(operation as "edit" | "create", input.targetPath);
    const root = checked.root;
    const stagingDir = `${root}/${STAGING_DIR_NAME}`;
    nodeFs.mkdirSync(stagingDir, { recursive: true });

    let originalExists = false;
    let originalHash: string | null = null;
    let originalBytes = 0;
    let originalText = "";
    try {
      const stat = nodeFs.statSync(checked.path);
      if (stat.isFile()) {
        originalExists = true;
        const buffer = nodeFs.readFileSync(checked.path);
        originalBytes = buffer.length;
        originalText = buffer.toString("utf8");
        originalHash = contentHashOfUtf8(originalText);
      } else {
        throw new CoWorkError({
          code: "tool/invalid-arguments",
          message: `target is not a regular file: ${input.targetPath.slice(0, 80)}`,
          userSafeMessage: "That path is not a regular file.",
        });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        originalExists = false;
      } else {
        throw error;
      }
    }

    const stagedPath = nodePath.join(stagingDir, `${sanitizeSegment(input.actionId)}.tmp`);
    const fd = nodeFs.openSync(stagedPath, "w");
    try {
      nodeFs.writeSync(fd, input.newContent);
      nodeFs.fsyncSync(fd);
    } finally {
      nodeFs.closeSync(fd);
    }

    const diffText = formatUnifiedDiff(splitLines(originalText), splitLines(input.newContent), {
      fromLabel: originalExists ? "a/original" : "a/new-file",
      toLabel: "b/proposed",
    });
    const stats = diffStats(splitLines(originalText), splitLines(input.newContent));

    const record: StagedWrite = {
      actionId: input.actionId,
      targetPath: checked.path,
      root,
      originalExists,
      originalHash,
      originalBytes,
      newContent: input.newContent,
      newHash: contentHashOfUtf8(input.newContent),
      newBytes: Buffer.byteLength(input.newContent, "utf8"),
      diffText,
      diffStats: { additions: stats.additions, deletions: stats.deletions },
      stagedPath,
      stagedAt: input.at,
    };
    this.staged.set(input.actionId, record);
    return record;
  }

  /** Look up a staged write without removing it (used for preview UIs). */
  peek(actionId: string): StagedWrite | null {
    return this.staged.get(actionId) ?? null;
  }

  /**
   * Commit a staged write. Refuses when the target changed since staging
   * (old-hash guard), re-verifies realpath, backs up the original, then
   * renames atomically.
   */
  commit(actionId: string, at: string, options: { expectedOriginalHash?: string | null } = {}): CommitResult {
    const record = this.staged.get(actionId);
    if (record === undefined) {
      throw new CoWorkError({
        code: "common/not-found",
        message: `no staged write for ${actionId.slice(0, 12)}`,
        userSafeMessage: "That staged change no longer exists. Please re-run the step.",
      });
    }

    // TOCTOU recheck immediately before write.
    const checked = this.fs.recheckBeforeWrite("edit", record.targetPath, nodeFs.existsSync(record.targetPath) ? nodeFs.realpathSync(record.targetPath) : record.targetPath);
    void checked;

    let currentHash: string | null = null;
    if (nodeFs.existsSync(record.targetPath)) {
      currentHash = contentHashOfUtf8(nodeFs.readFileSync(record.targetPath, "utf8"));
    }
    const expected = options.expectedOriginalHash !== undefined ? options.expectedOriginalHash : record.originalHash;
    if (expected === null && currentHash !== null) {
      throw new StaleTargetError(record.targetPath.split("/").pop() ?? "file", "<new file>", currentHash);
    }
    if (expected !== null && currentHash !== null && currentHash !== expected) {
      this.discard(actionId);
      throw new StaleTargetError(record.targetPath.split("/").pop() ?? "file", expected, currentHash);
    }
    if (expected !== null && currentHash === null && record.originalExists) {
      throw new CoWorkError({
        code: "tool/target-missing",
        message: "target disappeared after preview",
        userSafeMessage: "The previewed file no longer exists. Please re-run the step.",
      });
    }

    let backupPath: string | null = null;
    if (record.originalExists) {
      const backupDir = `${record.root}/${BACKUP_DIR_NAME}`;
      nodeFs.mkdirSync(backupDir, { recursive: true });
      const name = record.targetPath.split("/").pop() ?? "file";
      backupPath = nodePath.join(backupDir, `${Date.now()}-${sanitizeSegment(name)}`);
      nodeFs.copyFileSync(record.targetPath, backupPath);
    }

    // Ensure the parent directory exists for new files.
    const parent = record.targetPath.replace(/[/\\][^/\\]+$/u, "");
    nodeFs.mkdirSync(parent, { recursive: true });

    // Atomic replacement: fsync staged file, rename over target.
    const fd = nodeFs.openSync(record.stagedPath, "r+");
    try {
      nodeFs.fsyncSync(fd);
    } finally {
      nodeFs.closeSync(fd);
    }
    nodeFs.renameSync(record.stagedPath, record.targetPath);

    const dirFd = nodeFs.openSync(parent, "r");
    try {
      nodeFs.fsyncSync(dirFd);
    } catch {
      // directory fsync unsupported on some platforms; rename already atomic
    } finally {
      nodeFs.closeSync(dirFd);
    }

    this.undoLog.set(actionId, {
      actionId,
      targetPath: record.targetPath,
      backupPath,
      originalHash: record.originalHash,
      committedHash: record.newHash,
      undoneAt: null,
    });
    this.staged.delete(actionId);

    return {
      targetPath: record.targetPath,
      committedHash: record.newHash,
      backupPath,
      bytes: record.newBytes,
      committedAt: at,
    };
  }

  /** Undo a committed write by restoring the backup. */
  undo(actionId: string, at: string): UndoRecord {
    const record = this.undoLog.get(actionId);
    if (record === undefined) {
      throw new CoWorkError({
        code: "common/not-found",
        message: `no undo record for ${actionId.slice(0, 12)}`,
        userSafeMessage: "There is nothing recorded to undo for that action.",
      });
    }
    if (record.undoneAt !== null) {
      throw new CoWorkError({
        code: "common/invalid-state",
        message: "already undone",
        userSafeMessage: "That change was already undone.",
      });
    }
    if (record.backupPath !== null) {
      if (!nodeFs.existsSync(record.backupPath)) {
        throw new CoWorkError({
          code: "common/not-found",
          message: "backup missing",
          userSafeMessage: "The backup copy is missing; undo is not possible.",
        });
      }
      // Refuse to clobber later user edits: restore only if the current
      // content is exactly what this action wrote.
      const current = nodeFs.existsSync(record.targetPath)
        ? contentHashOfUtf8(nodeFs.readFileSync(record.targetPath, "utf8"))
        : null;
      const committedThen = record.committedHash;
      if (current !== null && committedThen !== null && current !== committedThen) {
        throw new CoWorkError({
          code: "common/conflict",
          message: "file changed after commit; undo would overwrite later edits",
          userSafeMessage: "The file changed after the write. Undo is refused to protect those edits.",
        });
      }
      nodeFs.copyFileSync(record.backupPath, record.targetPath);
    } else {
      // The action created a brand-new file: undo removes it.
      if (nodeFs.existsSync(record.targetPath)) {
        nodeFs.rmSync(record.targetPath, { force: true });
      }
    }
    const done: UndoRecord = { ...record, undoneAt: at };
    this.undoLog.set(actionId, done);
    return done;
  }

  /** Remove a staged file without committing (rejection path). */
  discard(actionId: string): boolean {
    const record = this.staged.get(actionId);
    if (record === undefined) {
      return false;
    }
    try {
      if (nodeFs.existsSync(record.stagedPath)) {
        nodeFs.rmSync(record.stagedPath, { force: true });
      }
    } catch {
      // best-effort cleanup
    }
    this.staged.delete(actionId);
    return true;
  }

  discardAll(): number {
    const count = this.staged.size;
    for (const actionId of [...this.staged.keys()]) {
      this.discard(actionId);
    }
    return count;
  }

}

function sanitizeSegment(segment: string): string {
  return segment.replace(/[^A-Za-z0-9._-]/gu, "_").slice(0, 120);
}
