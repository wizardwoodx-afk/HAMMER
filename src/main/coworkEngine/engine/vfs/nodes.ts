// ============================================================================
// VFS NODE TREE OPERATIONS
// ----------------------------------------------------------------------------
// VfsNode rows form a per-workspace tree. The schema declares `path` as
// GLOBALLY unique (one SQLite table for every workspace), so stored paths are
// namespaced under the workspace id: the user-facing path '/data/a.csv' in
// workspace W is stored as '/{W.id}/data/a.csv' and the root '/' is stored as
// '/{W.id}'. All translation happens in this module — every other layer only
// ever sees user-facing paths.
//
// All helpers accept an optional repository client so they compose inside an open
// `repo().$transaction`; when called with the default client, mutating helpers
// open their own transaction. Lookup helpers return rows (or null) and let
// callers wrap results in Result values; structural helpers return Result.
// ============================================================================

import type { VfsNode, FileClassification, VfsRepository, VfsNodeCreateData } from './types';
import { getVfsPorts } from './types';
function repo(): VfsRepository { return getVfsPorts().repo; }
import type { VfsOrigin } from '../shared/domainConstants';
import type { VfsNodeSummary } from '../shared/apiContracts';
import { err, ok, type Result, Errors, domainError } from './types';
import {
  assertSafePath,
  naturalCompare,
  tryNormalizePath,
} from './path-utils';
import { storeBlob } from './blobs';

type DbClient = VfsRepository;

/** A node row that may carry its joined classification (include: true). */
export type ClassifiableNode = VfsNode & { classification?: FileClassification | null };

/** Options accepted by ensurePath. */
export interface EnsurePathOptions {
  /** Expect the terminal node to be a directory (intermediates always are). */
  asDirectory: boolean;
  /** Origin stamped onto nodes created by this call. */
  origin?: VfsOrigin;
}

const EMPTY_BYTES = new Uint8Array(0);
const MAX_NODE_NAME_LENGTH = 255;

// ---------------------------------------------------------------------------
// Stored-path <-> user-path translation
// ---------------------------------------------------------------------------

/** Namespaced mount prefix for a workspace: '/{workspaceId}'. */
export function mountPrefix(workspaceId: string): string {
  return `/${workspaceId}`;
}

/** Translate a normalized user-facing path into its stored (namespaced) form. */
export function toStoredPath(workspaceId: string, userPath: string): string {
  const prefix = mountPrefix(workspaceId);
  return userPath === '/' ? prefix : `${prefix}${userPath}`;
}

/** Translate a stored (namespaced) path back to its user-facing form. */
export function toUserPath(workspaceId: string, storedPath: string): string {
  const prefix = mountPrefix(workspaceId);
  if (storedPath === prefix) return '/';
  if (storedPath.startsWith(`${prefix}/`)) return storedPath.slice(prefix.length);
  return storedPath;
}

// ---------------------------------------------------------------------------
// Lookups
// ---------------------------------------------------------------------------

/** Find a node by user-facing path (null for missing or malformed paths). */
export async function findNode(
  workspaceId: string,
  userPath: string,
  client: DbClient = repo(),
): Promise<VfsNode | null> {
  const normalized = tryNormalizePath(userPath);
  if (normalized === null) return null;
  const node = await client.vfsNode.findUnique({ where: { path: toStoredPath(workspaceId, normalized) } });
  return node !== null && node.workspaceId === workspaceId ? node : null;
}

/** Find a node by row id. */
export async function findNodeById(id: string, client: DbClient = repo()): Promise<VfsNode | null> {
  return client.vfsNode.findUnique({ where: { id } });
}

/** Find a node by path, including its classification row. */
export async function findNodeWithClassification(
  workspaceId: string,
  userPath: string,
  client: DbClient = repo(),
): Promise<ClassifiableNode | null> {
  const normalized = tryNormalizePath(userPath);
  if (normalized === null) return null;
  const node = await client.vfsNode.findUnique({
    where: { path: toStoredPath(workspaceId, normalized) },
    include: { classification: true },
  });
  return node !== null && node.workspaceId === workspaceId ? node : null;
}

// ---------------------------------------------------------------------------
// Ordering
// ---------------------------------------------------------------------------

/**
 * Directory-listing order: directories first, then names ascending with
 * natural (numeric-aware) comparison.
 */
export function orderNodes<T extends { isDirectory: boolean; name: string }>(nodes: readonly T[]): T[] {
  return [...nodes].sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    const cmp = naturalCompare(a.name, b.name);
    if (cmp !== 0) return cmp;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
}

/** Direct children of a node, in listing order. */
export async function listChildren(parentId: string, client: DbClient = repo()): Promise<VfsNode[]> {
  const children = await client.vfsNode.findMany({ where: { parentId } });
  return orderNodes(children);
}

/** All strict descendants of a node (path-prefix query, unsorted). */
export async function listDescendants(node: VfsNode, client: DbClient = repo()): Promise<VfsNode[]> {
  return client.vfsNode.findMany({
    where: { workspaceId: node.workspaceId, path: { startsWith: `${node.path}/` } },
  });
}

/** Node plus all of its descendants, sorted by stored path (depth-first). */
export async function collectSubtree(node: VfsNode, client: DbClient = repo()): Promise<VfsNode[]> {
  const descendants = await listDescendants(node, client);
  const subtree = [node, ...descendants];
  subtree.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return subtree;
}

/** Map of parentId -> direct child count over a node set (listing summaries). */
export function childCountsByParentId(nodes: readonly VfsNode[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const node of nodes) {
    if (node.parentId !== null) {
      counts.set(node.parentId, (counts.get(node.parentId) ?? 0) + 1);
    }
  }
  return counts;
}

// ---------------------------------------------------------------------------
// ensurePath — materialize a path, creating missing intermediates
// ---------------------------------------------------------------------------

function isUniqueViolation(thrown: unknown): boolean {
  return (
    typeof thrown === 'object' &&
    thrown !== null &&
    'code' in thrown &&
    (thrown as { code?: unknown }).code === 'P2002'
  );
}

async function createNodeOrFetch(
  tx: DbClient,
  data: VfsNodeCreateData,
  storedPath: string,
): Promise<VfsNode> {
  try {
    return await tx.vfsNode.create({ data });
  } catch (thrown) {
    if (isUniqueViolation(thrown)) {
      const raced = await tx.vfsNode.findUnique({ where: { path: storedPath } });
      if (raced !== null) return raced;
    }
    throw thrown;
  }
}

async function ensurePathInTx(
  tx: DbClient,
  workspaceId: string,
  userPath: string,
  opts: EnsurePathOptions,
): Promise<Result<VfsNode>> {
  const pathResult = assertSafePath(userPath);
  if (!pathResult.ok) return pathResult;
  const normalized = pathResult.value;
  const pathSegments = normalized === '/' ? [] : normalized.slice(1).split('/');
  const prefix = mountPrefix(workspaceId);

  const root = await tx.vfsNode.findUnique({ where: { path: prefix } });
  if (root === null) {
    return err(Errors.internal(`Workspace root node is missing for workspace '${workspaceId}'.`));
  }
  if (pathSegments.length === 0) {
    if (!opts.asDirectory) {
      return err(domainError('CONFLICT', `'/' is the workspace root directory and cannot hold file content.`));
    }
    return ok(root);
  }

  const origin = opts.origin ?? 'user_upload';
  let parent = root;
  for (let i = 0; i < pathSegments.length; i += 1) {
    const isLast = i === pathSegments.length - 1;
    const wantDirectory = isLast ? opts.asDirectory : true;
    const stored = `${prefix}/${pathSegments.slice(0, i + 1).join('/')}`;
    let node = await tx.vfsNode.findUnique({ where: { path: stored } });
    if (node === null) {
      const data: VfsNodeCreateData = {
        workspaceId,
        parentId: parent.id,
        name: pathSegments[i],
        path: stored,
        isDirectory: wantDirectory,
        byteSize: 0,
        origin,
      };
      if (!wantDirectory) {
        const emptyBlob = await storeBlob(EMPTY_BYTES, tx);
        data.blobId = emptyBlob.id;
      }
      node = await createNodeOrFetch(tx, data, stored);
    } else if (isLast) {
      if (wantDirectory && !node.isDirectory) {
        return err(domainError('CONFLICT', `'${normalized}' already exists as a file.`, { details: { path: normalized } }));
      }
      if (!wantDirectory && node.isDirectory) {
        return err(domainError('CONFLICT', `'${normalized}' already exists as a directory.`, { details: { path: normalized } }));
      }
    } else if (!node.isDirectory) {
      return err(
        domainError('NOT_A_DIRECTORY', `Path segment '${pathSegments[i]}' in '${normalized}' exists as a file.`, {
          details: { path: normalized },
        }),
      );
    }
    parent = node;
  }
  return ok(parent);
}

/**
 * Resolve a user-facing path, creating missing intermediate directories (and
 * the terminal node itself when absent). Files are created linked to the
 * empty blob. Existing nodes are returned as-is after a type check. When
 * called without an explicit client the walk runs inside its own transaction;
 * passing a transaction client composes into the caller's transaction.
 */
export async function ensurePath(
  workspaceId: string,
  userPath: string,
  opts: EnsurePathOptions,
  client: DbClient = repo(),
): Promise<Result<VfsNode>> {
  if (client === repo()) {
    try {
      return await repo().$transaction((tx) => ensurePathInTx(tx, workspaceId, userPath, opts), {
        timeout: 15_000,
      });
    } catch (thrown) {
      return err(Errors.internal(`ensurePath failed: ${thrown instanceof Error ? thrown.message : String(thrown)}`));
    }
  }
  return ensurePathInTx(client, workspaceId, userPath, opts);
}

// ---------------------------------------------------------------------------
// Content attachment, removal, subtree moves
// ---------------------------------------------------------------------------

/**
 * Link `bytes` onto an existing file node: store (or dedupe) the blob and
 * update the node's blobId, byteSize, origin and updatedAt in one write.
 */
export async function attachFileContent(
  node: { id: string },
  bytes: Uint8Array,
  origin: VfsOrigin,
  client: DbClient = repo(),
): Promise<VfsNode> {
  const blob = await storeBlob(bytes, client);
  return client.vfsNode.update({
    where: { id: node.id },
    data: { blobId: blob.id, byteSize: bytes.length, origin },
  });
}

/**
 * Delete a node and (explicitly) its whole subtree. `deletedPaths` returns
 * user-facing paths of every removed node for manifests and UI diffs. The
 * workspace root cannot be removed.
 */
export async function removeNode(
  node: VfsNode,
  opts: { recursive: boolean },
  client: DbClient = repo(),
): Promise<Result<{ deletedPaths: string[] }>> {
  if (node.parentId === null) {
    return err(Errors.invalidInput('The workspace root directory cannot be deleted.'));
  }
  const subtree = await collectSubtree(node, client);
  if (node.isDirectory && subtree.length > 1 && !opts.recursive) {
    return err(
      domainError('CONFLICT', `'${node.name}' is not empty (${subtree.length - 1} child node(s); pass recursive).`, {
        details: { childCount: subtree.length - 1 },
      }),
    );
  }
  await client.vfsNode.deleteMany({ where: { id: { in: subtree.map((n) => n.id) } } });
  const deletedPaths = subtree.map((n) => toUserPath(node.workspaceId, n.path));
  deletedPaths.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return ok({ deletedPaths });
}

function validateNodeName(name: string): Result<string> {
  if (name.length === 0) return err(Errors.invalidInput('Target name must be non-empty.', 'name'));
  if (name.length > MAX_NODE_NAME_LENGTH) {
    return err(Errors.invalidInput(`Target name exceeds ${MAX_NODE_NAME_LENGTH} characters.`, 'name'));
  }
  if (name.includes('/') || name.includes('\0') || name === '.' || name === '..') {
    return err(Errors.invalidInput(`Target name '${name}' is not a valid path segment.`, 'name'));
  }
  return ok(name);
}

/**
 * Move/rename a node and recompute every descendant's stored path. The move
 * target (new parent + new name) must not already exist; all path rewrites
 * happen inside the caller's transaction. Returns the moved node row.
 */
export async function moveSubtree(
  node: VfsNode,
  newParentUserPath: string,
  newName: string,
  client: DbClient = repo(),
): Promise<Result<VfsNode>> {
  if (node.parentId === null) {
    return err(Errors.invalidInput('The workspace root directory cannot be moved.'));
  }
  const nameResult = validateNodeName(newName);
  if (!nameResult.ok) return nameResult;
  const parentPath = tryNormalizePath(newParentUserPath);
  if (parentPath === null) {
    return err(Errors.invalidInput(`New parent path '${newParentUserPath}' is malformed.`, 'toPath'));
  }
  const parent = await client.vfsNode.findUnique({
    where: { path: toStoredPath(node.workspaceId, parentPath) },
  });
  if (parent === null || parent.workspaceId !== node.workspaceId) {
    return err(Errors.notFound('Target parent directory', parentPath));
  }
  if (!parent.isDirectory) {
    return err(domainError('NOT_A_DIRECTORY', `Target parent '${parentPath}' is a file.`, { details: { path: parentPath } }));
  }
  const targetStored = `${toStoredPath(node.workspaceId, parentPath)}/${newName}`;
  if (targetStored === node.path) {
    return err(domainError('CONFLICT', `Source and target paths are identical.`, { details: { path: toUserPath(node.workspaceId, node.path) } }));
  }
  const existingTarget = await client.vfsNode.findUnique({ where: { path: targetStored } });
  if (existingTarget !== null) {
    return err(domainError('ALREADY_EXISTS', `'${toUserPath(node.workspaceId, targetStored)}' already exists.`, {
      details: { path: toUserPath(node.workspaceId, targetStored) },
    }));
  }

  const descendants = await listDescendants(node, client);
  const sourceStored = node.path;
  const moved = await client.vfsNode.update({
    where: { id: node.id },
    data: { path: targetStored, name: newName, parentId: parent.id },
  });
  for (const descendant of descendants) {
    await client.vfsNode.update({
      where: { id: descendant.id },
      data: { path: `${targetStored}${descendant.path.slice(sourceStored.length)}` },
    });
  }
  return ok(moved);
}

// ---------------------------------------------------------------------------
// Result guard (shared by every VFS subsystem)
// ---------------------------------------------------------------------------

/**
 * Run a Result-returning VFS operation, converting any thrown error into an
 * INTERNAL DomainError so exceptions never cross the module boundary
 * . Inner early-returns stay Result-typed.
 */
export async function guardVfs<T>(fn: () => Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await fn();
  } catch (thrown) {
    return err(
      Errors.internal(thrown instanceof Error ? thrown.message : String(thrown)),
    );
  }
}

// ---------------------------------------------------------------------------
// Summaries & stats
// ---------------------------------------------------------------------------

/**
 * Project a node row into the wire-safe VfsNodeSummary, promoting joined
 * classification columns (mimeType / semanticCategory / language / riskScore).
 * `childCount` is only meaningful for directories.
 */
export function toNodeSummary(node: ClassifiableNode, childCount?: number | null): VfsNodeSummary {
  const classification = node.classification ?? null;
  return {
    id: node.id,
    name: node.name,
    path: toUserPath(node.workspaceId, node.path),
    isDirectory: node.isDirectory,
    byteSize: node.byteSize,
    origin: node.origin as VfsOrigin,
    mimeType: classification !== null ? classification.mimeType : null,
    semanticCategory: classification !== null ? classification.semanticCategory : null,
    language:
      classification !== null && classification.language.length > 0 ? classification.language : null,
    riskScore: classification !== null ? classification.riskScore : null,
    updatedAt: node.updatedAt.toISOString(),
    childCount: node.isDirectory ? (childCount ?? null) : null,
  };
}

/** Aggregate node count and byte total for a workspace (WorkspaceSummary stats). */
export async function countTreeStats(
  workspaceId: string,
  client: DbClient = repo(),
): Promise<{ nodeCount: number; totalBytes: number }> {
  const aggregate = await client.vfsNode.aggregate({
    where: { workspaceId },
    _count: { _all: true },
    _sum: { byteSize: true },
  });
  return {
    nodeCount: aggregate._count._all ?? 0,
    totalBytes: aggregate._sum.byteSize ?? 0,
  };
}
