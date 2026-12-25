// ============================================================================
// SNAPSHOT TIME MACHINE — content-addressable shadow snapshots & 1-click restore
// ----------------------------------------------------------------------------
// Every content-destructive mutation is guarded by a snapshot taken BEFORE the change
// (snapshot-then-run). A snapshot captures the full node manifest of a scope
// (the entire workspace, or explicit subtrees) with every file entry pointing
// at the immutable content-addressable blob it had at capture time — blobs
// are never mutated or garbage-collected, so a snapshot is a constant-space
// manifest regardless of content size.
//
// Restore semantics (single transaction):
//   1. A `pre_restore` safety snapshot of the CURRENT state is captured first,
//      so a restore is itself restorable.
//   2. Snapshot entries are replayed onto the tree (ensurePath + blob relink,
//      directories before files, parents before children).
//   3. Current nodes inside the captured scope that are NOT covered by a
//      snapshot entry are deleted (files created after the snapshot vanish),
//      and `wasDeleted` tombstones delete paths that were absent at capture
//      time.
//
// Entry paths are always user-facing absolute paths within the workspace
// ('/data/a.csv'), independent of the namespaced storage paths in nodes.ts.
// ============================================================================

import type { Snapshot, SnapshotEntry, VfsNode, VfsRepository } from './types';
import { getVfsPorts, vfsNow } from './types';
function repo(): VfsRepository { return getVfsPorts().repo; }
import { SNAPSHOT_TRIGGERS, type SnapshotTrigger } from '../shared/domainConstants';
import type { SnapshotSummary } from '../shared/apiContracts';
import { err, ok, type Result, Errors } from './types';
import { assertSafePath, basename, depth, isWithin } from './path-utils';
import { collectSubtree, ensurePath, findNode, guardVfs, toUserPath } from './nodes';
import { classifyAndPersist } from './classifier-bridge';

type DbClient = VfsRepository;

const DEFAULT_SNAPSHOT_LIMIT = 50;
const MAX_SNAPSHOT_LIMIT = 200;
const MAX_REASON_LENGTH = 500;

// ---------------------------------------------------------------------------
// Input types & row mapping
// ---------------------------------------------------------------------------

export interface SnapshotCreateInput {
  workspaceId: string;
  runId?: string | null;
  trigger: SnapshotTrigger;
  reason: string;
  /**
   * Explicit capture scope (user-facing paths). When omitted or empty the
   * entire workspace is captured. Scope paths that do not exist are recorded
   * as `wasDeleted` tombstones so restoring deletes anything later created
   * at those paths.
   */
  paths?: string[] | null;
}

function coerceTrigger(value: string): SnapshotTrigger {
  return (SNAPSHOT_TRIGGERS as readonly string[]).includes(value) ? (value as SnapshotTrigger) : 'manual';
}

function toSnapshotSummary(snapshot: Snapshot, entries: readonly SnapshotEntry[]): SnapshotSummary {
  const sorted = [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return {
    id: snapshot.id,
    workspaceId: snapshot.workspaceId,
    trigger: coerceTrigger(snapshot.trigger),
    reason: snapshot.reason,
    fileCount: snapshot.fileCount,
    totalBytes: snapshot.totalBytes,
    runId: snapshot.runId,
    createdAt: snapshot.createdAt.toISOString(),
    entries: sorted.map((entry) => ({
      path: entry.path,
      isDirectory: entry.isDirectory,
      byteSize: entry.byteSize,
      wasDeleted: entry.wasDeleted,
    })),
  };
}

// ---------------------------------------------------------------------------
// Capture (transactional core)
// ---------------------------------------------------------------------------

interface CapturedEntry {
  path: string;
  isDirectory: boolean;
  wasDeleted: boolean;
  byteSize: number;
  blobId: string | null;
}

/**
 * Capture a snapshot inside an open transaction. Scope resolution:
 *  - explicit `paths`: each existing node's full subtree; missing scope paths
 *    become wasDeleted tombstones.
 *  - otherwise: the entire workspace tree.
 * Returns the SnapshotSummary (entries included). Throws only on database
 * failures; callers must have pre-validated scope paths.
 */
export async function createSnapshotInTx(tx: DbClient, input: SnapshotCreateInput): Promise<SnapshotSummary> {
  const nodesById = new Map<string, VfsNode>();
  const tombstones = new Set<string>();

  if (input.paths !== null && input.paths !== undefined && input.paths.length > 0) {
    for (const scopePath of input.paths) {
      // Public callers pre-validate scope paths; skip defensively otherwise.
      const normalized = assertSafePath(scopePath);
      if (!normalized.ok) continue;
      const node = await findNode(input.workspaceId, normalized.value, tx);
      if (node === null) {
        tombstones.add(normalized.value);
        continue;
      }
      for (const member of await collectSubtree(node, tx)) {
        nodesById.set(member.id, member);
      }
    }
  } else {
    const all = await tx.vfsNode.findMany({ where: { workspaceId: input.workspaceId } });
    for (const node of all) nodesById.set(node.id, node);
  }

  const entries: CapturedEntry[] = [];
  for (const node of nodesById.values()) {
    entries.push({
      path: toUserPath(input.workspaceId, node.path),
      isDirectory: node.isDirectory,
      wasDeleted: false,
      byteSize: node.byteSize,
      blobId: node.blobId,
    });
  }
  const capturedPaths = new Set(entries.map((entry) => entry.path));
  for (const path of tombstones) {
    if (!capturedPaths.has(path)) {
      entries.push({ path, isDirectory: false, wasDeleted: true, byteSize: 0, blobId: null });
    }
  }
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const fileCount = entries.reduce((acc, entry) => acc + (entry.isDirectory || entry.wasDeleted ? 0 : 1), 0);
  const totalBytes = entries.reduce((acc, entry) => acc + (entry.isDirectory || entry.wasDeleted ? 0 : entry.byteSize), 0);

  const snapshot = await tx.snapshot.create({
    data: {
      workspaceId: input.workspaceId,
      runId: input.runId ?? null,
      trigger: input.trigger,
      reason: input.reason,
      fileCount,
      totalBytes,
    },
  });
  if (entries.length > 0) {
    await tx.snapshotEntry.createMany({
      data: entries.map((entry) => ({
        snapshotId: snapshot.id,
        path: entry.path,
        isDirectory: entry.isDirectory,
        wasDeleted: entry.wasDeleted,
        byteSize: entry.byteSize,
        blobId: entry.blobId,
      })),
    });
  }
  const distinctBlobIds = [...new Set(entries.flatMap((entry) => (entry.blobId !== null ? [entry.blobId] : [])))];
  if (distinctBlobIds.length > 0) {
    await tx.snapshotBlob.createMany({
      data: distinctBlobIds.map((blobId) => ({ snapshotId: snapshot.id, blobId })),
    });
  }

  return {
    id: snapshot.id,
    workspaceId: snapshot.workspaceId,
    trigger: input.trigger,
    reason: input.reason,
    fileCount,
    totalBytes,
    runId: input.runId ?? null,
    createdAt: snapshot.createdAt.toISOString(),
    entries: entries.map(({ path, isDirectory, byteSize, wasDeleted }) => ({
      path,
      isDirectory,
      byteSize,
      wasDeleted,
    })),
  };
}

/**
 * Capture a snapshot of a workspace (full tree, or explicit subtrees when
 * `paths` is provided). Public, Result-typed entry point.
 */
export async function createSnapshot(input: SnapshotCreateInput): Promise<Result<SnapshotSummary>> {
  if (!(SNAPSHOT_TRIGGERS as readonly string[]).includes(input.trigger)) {
    return err(Errors.invalidInput(`Unknown snapshot trigger '${String(input.trigger)}'.`, 'trigger'));
  }
  const reason = input.reason.trim();
  if (reason.length === 0) return err(Errors.invalidInput('Snapshot reason must be non-empty.', 'reason'));
  if (reason.length > MAX_REASON_LENGTH) {
    return err(Errors.invalidInput(`Snapshot reason exceeds ${MAX_REASON_LENGTH} characters.`, 'reason'));
  }
  const scopePaths: string[] | null = input.paths ?? null;
  if (scopePaths !== null) {
    for (const scopePath of scopePaths) {
      const checked = assertSafePath(scopePath);
      if (!checked.ok) return checked;
    }
  }

  return guardVfs(async () => {
    const workspace = await repo().workspace.findUnique({
      where: { id: input.workspaceId },
      select: { id: true },
    });
    if (workspace === null) return err(Errors.notFound('Workspace', input.workspaceId));
    const summary = await repo().$transaction(
      (tx) =>
        createSnapshotInTx(tx, {
          workspaceId: input.workspaceId,
          runId: input.runId ?? null,
          trigger: input.trigger,
          reason,
          paths: scopePaths,
        }),
      { timeout: 30_000, maxWait: 10_000 },
    );
    return ok(summary);
  });
}

// ---------------------------------------------------------------------------
// Reads & deletion
// ---------------------------------------------------------------------------

/** List a workspace's snapshots, newest first (entries included). */
export async function listSnapshots(
  workspaceId: string,
  limit = DEFAULT_SNAPSHOT_LIMIT,
): Promise<Result<SnapshotSummary[]>> {
  return guardVfs(async () => {
    const workspace = await repo().workspace.findUnique({ where: { id: workspaceId }, select: { id: true } });
    if (workspace === null) return err(Errors.notFound('Workspace', workspaceId));
    const take = Math.min(Math.max(limit, 1), MAX_SNAPSHOT_LIMIT);
    const snapshots = await repo().snapshot.findMany({
      where: { workspaceId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take,
      include: { entries: true },
    });
    return ok(snapshots.map((snapshot) => toSnapshotSummary(snapshot, snapshot.entries)));
  });
}

/** Fetch one snapshot (with its full entry manifest) by id. */
export async function getSnapshot(snapshotId: string): Promise<Result<SnapshotSummary>> {
  return guardVfs(async () => {
    const snapshot = await repo().snapshot.findUnique({
      where: { id: snapshotId },
      include: { entries: true },
    });
    if (snapshot === null) return err(Errors.notFound('Snapshot', snapshotId));
    return ok(toSnapshotSummary(snapshot, snapshot.entries));
  });
}

/** Delete a snapshot (entries and blob links cascade; blobs are retained). */
export async function deleteSnapshot(snapshotId: string): Promise<Result<{ deleted: true }>> {
  return guardVfs(async () => {
    const snapshot = await repo().snapshot.findUnique({ where: { id: snapshotId }, select: { id: true } });
    if (snapshot === null) return err(Errors.notFound('Snapshot', snapshotId));
    await repo().snapshot.delete({ where: { id: snapshotId } });
    return ok({ deleted: true } as const);
  });
}

// ---------------------------------------------------------------------------
// Restore
// ---------------------------------------------------------------------------

/**
 * Minimal set of top-level scope roots covered by a snapshot: entry paths
 * that are not nested inside any other entry path. A full-workspace snapshot
 * yields ['/']; a single-file pre-mutation snapshot yields that file's path.
 */
function computeScopeRoots(entryPaths: readonly string[]): string[] {
  return entryPaths.filter((path) => !entryPaths.some((other) => other !== path && isWithin(other, path)));
}

/**
 * Restore a snapshot atomically:
 *   (a) capture a `pre_restore` safety snapshot of the current state,
 *   (b) replay snapshot entries (directories first, then files by depth),
 *   (c) delete current in-scope nodes absent from the snapshot plus any
 *       tombstoned paths.
 * Returns the user-facing restored and deleted path manifests.
 */
export async function restoreSnapshot(
  snapshotId: string,
): Promise<Result<{ restoredPaths: string[]; deletedPaths: string[] }>> {
  return guardVfs(async () => {
    const snapshot = await repo().snapshot.findUnique({
      where: { id: snapshotId },
      include: { entries: true },
    });
    if (snapshot === null) return err(Errors.notFound('Snapshot', snapshotId));
    const workspace = await repo().workspace.findUnique({
      where: { id: snapshot.workspaceId },
      select: { id: true },
    });
    if (workspace === null) return err(Errors.notFound('Workspace', snapshot.workspaceId));

    return repo().$transaction(
      async (tx) => {
        // (a) Safety capture of the current state — the restore itself is
        // restorable via this shadow snapshot.
        await createSnapshotInTx(tx, {
          workspaceId: snapshot.workspaceId,
          runId: null,
          trigger: 'pre_restore',
          reason: `Safety capture before restoring snapshot ${snapshot.id}`,
          paths: null,
        });

        const currentNodes = await tx.vfsNode.findMany({ where: { workspaceId: snapshot.workspaceId } });
        const currentByPath = new Map(
          currentNodes.map((node) => [toUserPath(snapshot.workspaceId, node.path), node] as const),
        );

        const covered = snapshot.entries.filter((entry) => !entry.wasDeleted);
        const coveredByPath = new Map(covered.map((entry) => [entry.path, entry] as const));
        const tombstonePaths = new Set(
          snapshot.entries.filter((entry) => entry.wasDeleted).map((entry) => entry.path),
        );
        const scopeRoots = computeScopeRoots(snapshot.entries.map((entry) => entry.path));

        // (c-pre) Deletion pass — computed first so type mismatches free the
        // path before the replay pass recreates the correct node kind.
        const toDelete: VfsNode[] = [];
        for (const [path, node] of currentByPath) {
          if (tombstonePaths.has(path)) {
            toDelete.push(node);
            continue;
          }
          const inScope = scopeRoots.some((root) => isWithin(root, path));
          if (!inScope) continue;
          const entry = coveredByPath.get(path);
          if (entry === undefined || entry.isDirectory !== node.isDirectory) {
            toDelete.push(node);
          }
        }
        if (toDelete.length > 0) {
          await tx.vfsNode.deleteMany({ where: { id: { in: toDelete.map((node) => node.id) } } });
        }

        // (b) Replay pass — directories shallow-to-deep, then files.
        const restoredPaths: string[] = [];
        const byDepth = (a: SnapshotEntry, b: SnapshotEntry) =>
          depth(a.path) - depth(b.path) || (a.path < b.path ? -1 : 1);
        const directories = covered.filter((entry) => entry.isDirectory).sort(byDepth);
        for (const entry of directories) {
          const ensured = await ensurePath(snapshot.workspaceId, entry.path, { asDirectory: true }, tx);
          if (!ensured.ok) return ensured;
          restoredPaths.push(entry.path);
        }
        const files = covered.filter((entry) => !entry.isDirectory).sort(byDepth);
        for (const entry of files) {
          const ensured = await ensurePath(snapshot.workspaceId, entry.path, { asDirectory: false }, tx);
          if (!ensured.ok) return ensured;
          const node = ensured.value;
          if (entry.blobId !== null) {
            await tx.vfsNode.update({
              where: { id: node.id },
              data: { blobId: entry.blobId, byteSize: entry.byteSize },
            });
            // Content may differ from the node's previous life: re-classify.
            const blob = await tx.fileBlob.findUnique({ where: { id: entry.blobId } });
            if (blob !== null) {
              await classifyAndPersist(
                tx,
                node.id,
                basename(entry.path),
                new Uint8Array(blob.content),
                blob.sha256,
              );
            }
          }
          restoredPaths.push(entry.path);
        }

        await tx.workspace.update({
          where: { id: snapshot.workspaceId },
          data: { lastActiveAt: vfsNow() },
        });

        const deletedPaths = toDelete
          .map((node) => toUserPath(snapshot.workspaceId, node.path))
          .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        restoredPaths.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        return ok({ restoredPaths, deletedPaths });
      },
      { timeout: 45_000, maxWait: 10_000 },
    );
  });
}
