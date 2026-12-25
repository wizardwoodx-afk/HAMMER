// ============================================================================
// VFS READ / WRITE / MOVE / DELETE — the public surface
// ----------------------------------------------------------------------------
// The "snapshot-then-run" contract is enforced here: every mutating
// operation that can destroy prior content (overwrite, delete, move) captures
// a pre-mutation snapshot of the affected subtree INSIDE the same transaction
// as the mutation itself. Access-mode gates run before any write touches the
// database: archived workspaces reject all writes, read_only mounts reject
// writes with READ_ONLY_MOUNT.
//
// Reads decode bytes through the BOM-aware text codec and consult the stored
// classification to decide text-vs-binary. `readNodeBytes` gives the terminal
// and tool engines direct byte access without an HTTP round-trip.
// ============================================================================

import { getVfsPorts, type VfsRepository, vfsNow } from './types';
function repo(): VfsRepository { return getVfsPorts().repo; }
import {
  VFS_MAX_FILE_BYTES,
  VFS_ORIGINS,
  type VfsOrigin,
} from '../shared/domainConstants';
import type { ClassificationReport, VfsDirectoryListing, VfsNodeSummary } from '../shared/apiContracts';
import { err, ok, type Result, Errors, domainError } from './types';
import { assertSafePath, basename, dirname, isWithin } from './path-utils';
import {
  attachFileContent,
  childCountsByParentId,
  collectSubtree,
  ensurePath,
  findNode,
  findNodeWithClassification,
  guardVfs,
  moveSubtree,
  orderNodes,
  toNodeSummary,
  toUserPath,
} from './nodes';
import { decodeBase64Strict, decodeTextBytes, hashBytes, toBase64 } from './blobs';
import { classifyAndPersist, parseClassificationReport } from './classifier-bridge';
import { createSnapshotInTx } from './snapshots';

// ---------------------------------------------------------------------------
// Payload types
// ---------------------------------------------------------------------------

export interface ReadFilePayload {
  node: VfsNodeSummary;
  text: string | null;
  base64: string;
  byteSize: number;
  classification: ClassificationReport | null;
}

export interface WriteFileInput {
  workspaceId: string;
  path: string;
  /** UTF-8 text content XOR base64 binary payload — exactly one. */
  text?: string;
  base64?: string;
  origin?: VfsOrigin;
  actor?: string;
}

export interface WriteFilePayload {
  node: VfsNodeSummary;
  classification: ClassificationReport | null;
  previousExisted: boolean;
}

export interface ReadNodeBytesPayload {
  bytes: Uint8Array;
  node: VfsNodeSummary;
}

// ---------------------------------------------------------------------------
// Shared guards
// ---------------------------------------------------------------------------

interface WorkspaceGate {
  id: string;
  slug: string;
  accessMode: string;
  isArchived: boolean;
}

/** Common write-path gate: existence, archive state and access mode. */
async function gateWorkspaceForWrite(workspaceId: string): Promise<Result<WorkspaceGate>> {
  const workspace = await repo().workspace.findUnique({ where: { id: workspaceId } });
  if (workspace === null) return err(Errors.notFound('Workspace', workspaceId));
  if (workspace.isArchived) {
    return err(
      domainError('WORKSPACE_ARCHIVED', `Workspace '${workspace.slug}' is archived and accepts no writes.`, {
        details: { workspaceId },
      }),
    );
  }
  if (workspace.accessMode === 'read_only') {
    return err(
      domainError('READ_ONLY_MOUNT', `Workspace '${workspace.slug}' is mounted read-only.`, {
        details: { workspaceId, accessMode: 'read_only' },
      }),
    );
  }
  return ok({
    id: workspace.id,
    slug: workspace.slug,
    accessMode: workspace.accessMode,
    isArchived: workspace.isArchived,
  });
}

/** Classification kinds whose bytes should surface as decoded text. */
function isTextualKind(structuralKind: string | undefined): boolean {
  if (structuralKind === undefined) return true;
  return structuralKind === 'text' || structuralKind === 'unknown';
}

// ---------------------------------------------------------------------------
// readFile / readNodeBytes
// ---------------------------------------------------------------------------

/** Read a file: raw base64, decoded text (null for binary), classification. */
export async function readFile(workspaceId: string, path: string): Promise<Result<ReadFilePayload>> {
  return guardVfs(async () => {
    const pathResult = assertSafePath(path);
    if (!pathResult.ok) return pathResult;
    const userPath = pathResult.value;

    const workspace = await repo().workspace.findUnique({ where: { id: workspaceId }, select: { id: true } });
    if (workspace === null) return err(Errors.notFound('Workspace', workspaceId));

    const node = await findNodeWithClassification(workspaceId, userPath);
    if (node === null) return err(Errors.notFound('File', userPath));
    if (node.isDirectory) {
      return err(domainError('NOT_A_FILE', `'${userPath}' is a directory, not a file.`, { details: { path: userPath } }));
    }
    if (node.blobId === null) {
      return err(Errors.internal(`File '${userPath}' has no linked content blob.`));
    }
    const blob = await repo().fileBlob.findUnique({ where: { id: node.blobId } });
    if (blob === null) {
      return err(Errors.internal(`Content blob for '${userPath}' is missing from the store.`));
    }

    const bytes = new Uint8Array(blob.content);
    const classification = parseClassificationReport(node.classification?.resultJson);
    const text = isTextualKind(classification?.identity.structuralKind)
      ? decodeTextBytes(bytes).text
      : null;

    return ok({
      node: toNodeSummary(node),
      text,
      base64: toBase64(bytes),
      byteSize: bytes.length,
      classification,
    });
  });
}

/** Direct byte access for the terminal engine and tools (no HTTP round-trip). */
export async function readNodeBytes(
  workspaceId: string,
  path: string,
): Promise<Result<ReadNodeBytesPayload>> {
  return guardVfs(async () => {
    const pathResult = assertSafePath(path);
    if (!pathResult.ok) return pathResult;
    const userPath = pathResult.value;

    const workspace = await repo().workspace.findUnique({ where: { id: workspaceId }, select: { id: true } });
    if (workspace === null) return err(Errors.notFound('Workspace', workspaceId));

    const node = await findNodeWithClassification(workspaceId, userPath);
    if (node === null) return err(Errors.notFound('File', userPath));
    if (node.isDirectory) {
      return err(domainError('NOT_A_FILE', `'${userPath}' is a directory, not a file.`, { details: { path: userPath } }));
    }
    if (node.blobId === null) {
      return err(Errors.internal(`File '${userPath}' has no linked content blob.`));
    }
    const blob = await repo().fileBlob.findUnique({ where: { id: node.blobId } });
    if (blob === null) {
      return err(Errors.internal(`Content blob for '${userPath}' is missing from the store.`));
    }
    return ok({ bytes: new Uint8Array(blob.content), node: toNodeSummary(node) });
  });
}

// ---------------------------------------------------------------------------
// writeFile — snapshot-then-run
// ---------------------------------------------------------------------------

/**
 * Create or overwrite a file. Exactly one of `text` (UTF-8) or `base64`
 * (binary) must be provided. When overwriting existing content, a
 * `pre_mutation` snapshot of that path is captured inside the same
 * transaction as the write (pre-mutation snapshot). The content is
 * classified and persisted before the node summary is returned.
 */
export async function writeFile(input: WriteFileInput): Promise<Result<WriteFilePayload>> {
  const origin: VfsOrigin = input.origin ?? 'user_upload';
  if (!(VFS_ORIGINS as readonly string[]).includes(origin)) {
    return err(Errors.invalidInput(`Unknown VFS origin '${String(origin)}'.`, 'origin'));
  }
  const actor = input.actor !== undefined && input.actor.trim().length > 0 ? input.actor.trim() : 'system';

  const pathResult = assertSafePath(input.path);
  if (!pathResult.ok) return pathResult;
  const userPath = pathResult.value;

  const hasText = typeof input.text === 'string';
  const hasBase64 = typeof input.base64 === 'string';
  if (hasText && hasBase64) {
    return err(Errors.invalidInput('Provide exactly one of text or base64, not both.', 'text'));
  }
  if (!hasText && !hasBase64) {
    return err(Errors.invalidInput('Provide either text or base64 content.', 'text'));
  }
  let bytes: Uint8Array;
  if (hasText) {
    bytes = new TextEncoder().encode(input.text);
  } else {
    const decoded = decodeBase64Strict(input.base64 as string);
    if (!decoded.ok) return decoded;
    bytes = decoded.value;
  }
  if (bytes.length > VFS_MAX_FILE_BYTES) {
    return err(
      Errors.invalidInput(
        `Payload of ${bytes.length} bytes exceeds the ${VFS_MAX_FILE_BYTES}-byte VFS write limit.`,
        'content',
      ),
    );
  }

  return guardVfs(async () => {
    const gate = await gateWorkspaceForWrite(input.workspaceId);
    if (!gate.ok) return gate;

    const previous = await findNode(input.workspaceId, userPath);
    if (previous !== null && previous.isDirectory) {
      return err(
        domainError('CONFLICT', `'${userPath}' already exists as a directory.`, { details: { path: userPath } }),
      );
    }
    const previousExisted = previous !== null;

    return repo().$transaction(
      async (tx) => {
        // guard: shadow snapshot of the affected subtree BEFORE the
        // mutation, only when there is prior content to lose.
        if (previousExisted) {
          await createSnapshotInTx(tx, {
            workspaceId: input.workspaceId,
            runId: null,
            trigger: 'pre_mutation',
            reason: `write:${userPath} by ${actor}`,
            paths: [userPath],
          });
        }

        const ensured = await ensurePath(input.workspaceId, userPath, { asDirectory: false, origin }, tx);
        if (!ensured.ok) return ensured;
        const updated = await attachFileContent(ensured.value, bytes, origin, tx);
        const classification = await classifyAndPersist(
          tx,
          updated.id,
          basename(userPath),
          bytes,
          hashBytes(bytes),
        );
        await tx.workspace.update({
          where: { id: input.workspaceId },
          data: { lastActiveAt: vfsNow() },
        });

        const fresh = await tx.vfsNode.findUnique({
          where: { id: updated.id },
          include: { classification: true },
        });
        return ok({
          node: toNodeSummary(fresh ?? updated),
          classification,
          previousExisted,
        });
      },
      { timeout: 30_000, maxWait: 10_000 },
    );
  });
}

// ---------------------------------------------------------------------------
// Directory operations
// ---------------------------------------------------------------------------

/** Create (or idempotently return) a directory, materializing parents. */
export async function createDirectory(workspaceId: string, path: string): Promise<Result<VfsNodeSummary>> {
  const pathResult = assertSafePath(path);
  if (!pathResult.ok) return pathResult;

  return guardVfs(async () => {
    const gate = await gateWorkspaceForWrite(workspaceId);
    if (!gate.ok) return gate;

    return repo().$transaction(async (tx) => {
      const ensured = await ensurePath(workspaceId, pathResult.value, { asDirectory: true }, tx);
      if (!ensured.ok) return ensured;
      const childCount = await tx.vfsNode.count({ where: { parentId: ensured.value.id } });
      await tx.workspace.update({ where: { id: workspaceId }, data: { lastActiveAt: vfsNow() } });
      return ok(toNodeSummary(ensured.value, childCount));
    }, { timeout: 20_000, maxWait: 10_000 });
  });
}

/** List a directory (children ordered: directories first, natural names). */
export async function listDirectory(
  workspaceId: string,
  path: string,
  opts: { recursive?: boolean } = {},
): Promise<Result<VfsDirectoryListing>> {
  return guardVfs(async () => {
    const pathResult = assertSafePath(path);
    if (!pathResult.ok) return pathResult;
    const userPath = pathResult.value;

    const workspace = await repo().workspace.findUnique({ where: { id: workspaceId }, select: { id: true } });
    if (workspace === null) return err(Errors.notFound('Workspace', workspaceId));

    const dir = await findNode(workspaceId, userPath);
    if (dir === null) return err(Errors.notFound('Directory', userPath));
    if (!dir.isDirectory) {
      return err(
        domainError('NOT_A_DIRECTORY', `'${userPath}' is a file, not a directory.`, { details: { path: userPath } }),
      );
    }

    if (!opts.recursive) {
      const children = orderNodes(
        await repo().vfsNode.findMany({ where: { parentId: dir.id }, include: { classification: true } }),
      );
      const directoryIds = children.filter((child) => child.isDirectory).map((child) => child.id);
      const counts = new Map<string, number>();
      if (directoryIds.length > 0) {
        const descendants = await repo().vfsNode.findMany({
          where: { workspaceId, path: { startsWith: `${dir.path}/` } },
        });
        for (const [parentId, count] of childCountsByParentId(descendants)) {
          if (directoryIds.includes(parentId)) counts.set(parentId, count);
        }
      }
      return ok({
        path: userPath,
        nodes: children.map((child) =>
          toNodeSummary(child, child.isDirectory ? (counts.get(child.id) ?? 0) : null),
        ),
      });
    }

    const descendants = (
      await repo().vfsNode.findMany({
        where: { workspaceId, path: { startsWith: `${dir.path}/` } },
        include: { classification: true },
      })
    ).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const counts = childCountsByParentId(descendants);
    return ok({
      path: userPath,
      nodes: descendants.map((node) =>
        toNodeSummary(node, node.isDirectory ? (counts.get(node.id) ?? 0) : null),
      ),
    });
  });
}

/** Inspect a single node (size, classification promotion, child count). */
export async function statNode(workspaceId: string, path: string): Promise<Result<VfsNodeSummary>> {
  return guardVfs(async () => {
    const pathResult = assertSafePath(path);
    if (!pathResult.ok) return pathResult;
    const userPath = pathResult.value;

    const workspace = await repo().workspace.findUnique({ where: { id: workspaceId }, select: { id: true } });
    if (workspace === null) return err(Errors.notFound('Workspace', workspaceId));

    const node = await findNodeWithClassification(workspaceId, userPath);
    if (node === null) return err(Errors.notFound('Node', userPath));
    const childCount = node.isDirectory
      ? await repo().vfsNode.count({ where: { parentId: node.id } })
      : null;
    return ok(toNodeSummary(node, childCount));
  });
}

// ---------------------------------------------------------------------------
// deleteNode / moveNode
// ---------------------------------------------------------------------------

/**
 * Delete a file or directory. Non-empty directories require
 * { recursive: true }. When the subtree contains any file content, a
 * pre-mutation snapshot is captured inside the deletion transaction.
 */
export async function deleteNode(
  workspaceId: string,
  path: string,
  opts: { recursive?: boolean } = {},
): Promise<Result<{ deletedPaths: string[] }>> {
  const pathResult = assertSafePath(path);
  if (!pathResult.ok) return pathResult;
  const userPath = pathResult.value;
  const recursive = opts.recursive ?? false;

  return guardVfs(async () => {
    const gate = await gateWorkspaceForWrite(workspaceId);
    if (!gate.ok) return gate;

    const node = await findNode(workspaceId, userPath);
    if (node === null) return err(Errors.notFound('File or directory', userPath));
    if (node.parentId === null) {
      return err(Errors.invalidInput('The workspace root directory cannot be deleted.'));
    }

    return repo().$transaction(
      async (tx) => {
        const subtree = await collectSubtree(node, tx);
        if (node.isDirectory && subtree.length > 1 && !recursive) {
          return err(
            domainError(
              'CONFLICT',
              `'${userPath}' is not empty (${subtree.length - 1} child node(s); pass recursive).`,
              { details: { path: userPath, childCount: subtree.length - 1 } },
            ),
          );
        }
        const hasFiles = subtree.some((member) => !member.isDirectory);
        if (hasFiles) {
          await createSnapshotInTx(tx, {
            workspaceId,
            runId: null,
            trigger: 'pre_mutation',
            reason: `delete:${userPath}`,
            paths: [userPath],
          });
        }
        await tx.vfsNode.deleteMany({ where: { id: { in: subtree.map((member) => member.id) } } });
        await tx.workspace.update({ where: { id: workspaceId }, data: { lastActiveAt: vfsNow() } });

        const deletedPaths = subtree
          .map((member) => toUserPath(workspaceId, member.path))
          .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        return ok({ deletedPaths });
      },
      { timeout: 30_000, maxWait: 10_000 },
    );
  });
}

/**
 * Move or rename a node. The target must not exist, its parent directory
 * must, and moving a directory into its own subtree is rejected. When the
 * moved subtree contains files, a pre-mutation snapshot is captured inside
 * the move transaction.
 */
export async function moveNode(
  workspaceId: string,
  fromPath: string,
  toPath: string,
): Promise<Result<{ node: VfsNodeSummary }>> {
  const fromResult = assertSafePath(fromPath);
  if (!fromResult.ok) return fromResult;
  const toResult = assertSafePath(toPath);
  if (!toResult.ok) return toResult;
  const from = fromResult.value;
  const to = toResult.value;

  if (from === '/') {
    return err(Errors.invalidInput('The workspace root directory cannot be moved.'));
  }
  if (from === to) {
    return err(
      domainError('CONFLICT', `Source and target paths are identical ('${from}').`, { details: { path: from } }),
    );
  }
  if (isWithin(from, to)) {
    return err(
      domainError('CONFLICT', `Cannot move '${from}' into its own subtree ('${to}').`, {
        details: { from, to },
      }),
    );
  }

  return guardVfs(async () => {
    const gate = await gateWorkspaceForWrite(workspaceId);
    if (!gate.ok) return gate;

    const node = await findNode(workspaceId, from);
    if (node === null) return err(Errors.notFound('File or directory', from));

    const target = await findNode(workspaceId, to);
    if (target !== null) {
      return err(
        domainError('ALREADY_EXISTS', `'${to}' already exists.`, { details: { path: to } }),
      );
    }
    const parentPath = dirname(to);
    const parent = await findNode(workspaceId, parentPath);
    if (parent === null || !parent.isDirectory) {
      return err(Errors.notFound('Target parent directory', parentPath));
    }

    return repo().$transaction(
      async (tx) => {
        const subtree = await collectSubtree(node, tx);
        if (subtree.some((member) => !member.isDirectory)) {
          await createSnapshotInTx(tx, {
            workspaceId,
            runId: null,
            trigger: 'pre_mutation',
            reason: `move:${from} -> ${to}`,
            paths: [from],
          });
        }
        const moved = await moveSubtree(node, parentPath, basename(to), tx);
        if (!moved.ok) return moved;
        await tx.workspace.update({ where: { id: workspaceId }, data: { lastActiveAt: vfsNow() } });

        const fresh = await tx.vfsNode.findUnique({
          where: { id: moved.value.id },
          include: { classification: true },
        });
        const childCount =
          fresh !== null && fresh.isDirectory
            ? await tx.vfsNode.count({ where: { parentId: fresh.id } })
            : null;
        return ok({ node: toNodeSummary(fresh ?? moved.value, childCount) });
      },
      { timeout: 30_000, maxWait: 10_000 },
    );
  });
}
