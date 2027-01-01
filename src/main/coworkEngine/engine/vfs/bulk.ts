// ============================================================================
// VFS BULK OPERATIONS — tree copies, moves, deletes, batch writes & census
// ----------------------------------------------------------------------------
// Bulk primitives over the VfsNode tree for agent tools and operator
// workflows that would otherwise issue hundreds of single-node calls:
//
//   * copyTree      — deep tree copy sharing content-addressed blobs
//                     (identical content is stored once, referenced twice).
//   * moveTree      — subtree move/rename (single root UPDATE + recursive
//                     descendant path recompute, delegated to moveSubtree).
//   * deleteTree    — always-recursive subtree delete with node counts.
//   * bulkWrite     - batched file writes routed through the
//                     readFile/writeFile path (pre-mutation snapshot + classify
//                     per file), with per-file error aggregation.
//   * dedupeReport  — blobs referenced by >1 node in a workspace and the
//                     wasted-byte total those duplicates imply.
//   * exportTree    — a file MANIFEST (path/size/mime/sha256) for a subtree.
//                     Content export is deliberately out of scope: bytes live
//                     in the content-addressed store and streaming them out
//                     is the ops exporter's job, not the VFS's.
//   * treeStats     — subtree census (counts, bytes, per-extension, extremes).
//   * searchByClassification — file lookup joined through FileClassification
//                     rows (category / language / minimum risk score).
//
// House rules honored here: every mutating bulk operation gates the workspace
// (archived → WORKSPACE_ARCHIVED, read_only → READ_ONLY_MOUNT) BEFORE any
// write, and captures a pre-mutation snapshot inside the mutation transaction
// whenever prior content can be destroyed (copy-with-overwrite, move, delete)
// — the same pre-mutation snapshot contract read-write.ts enforces.
//
// Caps: copyTree refuses subtrees larger than 2000 nodes; bulkWrite refuses
// batches larger than 200 files. Both fail loudly (INVALID_INPUT) rather than
// silently truncating, so callers never mistake a partial operation for a
// complete one.
// ============================================================================

import { z } from 'zod';
import type { VfsNode, FileClassification } from './types';
import { getVfsPorts, type VfsRepository, vfsNow } from './types';
function repo(): VfsRepository { return getVfsPorts().repo; }
import { VFS_ORIGINS } from '../shared/domainConstants';
import { idSchema, pathSchema } from '../shared/apiSchemas';
import { err, ok, type Result, Errors, domainError, type DomainError } from './types';
import { assertSafePath, basename, dirname, extname, isWithin, joinPath } from './path-utils';
import { collectSubtree, findNode, guardVfs, moveSubtree, toStoredPath, toUserPath } from './nodes';
import { createSnapshotInTx } from './snapshots';
import { classifyAndPersist } from './classifier-bridge';
import { writeFile } from './read-write';

// ---------------------------------------------------------------------------
// Public payload & input types
// ---------------------------------------------------------------------------

export interface CopyTreeInput {
  readonly workspaceId: string;
  readonly fromPath: string;
  readonly toPath: string;
  /** Allow overwriting existing destination files (default false = skip). */
  readonly overwrite?: boolean;
}

export interface CopyTreePayload {
  /** Nodes created or overwritten (directories + files). */
  readonly copied: number;
  /** Source nodes skipped: existing files without `overwrite`, or subtrees blocked by type conflicts. */
  readonly skipped: number;
  /** Total file bytes linked (logical size — blobs are shared, not duplicated). */
  readonly bytes: number;
}

export interface MoveTreeInput {
  readonly workspaceId: string;
  readonly fromPath: string;
  readonly toPath: string;
}

export interface MoveTreePayload {
  /** Nodes reparented/path-recomputed, including the moved root. */
  readonly moved: number;
}

export interface DeleteTreePayload {
  /** Total nodes removed (files + directories, including the root). */
  readonly deleted: number;
  /** How many of the removed nodes were directories. */
  readonly directories: number;
}

export interface BulkWriteFile {
  readonly path: string;
  /** UTF-8 text content XOR base64 binary payload — exactly one. */
  readonly text?: string;
  readonly base64?: string;
}

export interface BulkWriteOptions {
  /** Skip (instead of overwrite) files that already exist at the path. */
  readonly skipExisting?: boolean;
  /** Origin stamped on written nodes (VFS_ORIGINS). */
  readonly origin?: (typeof VFS_ORIGINS)[number];
  /** Actor label for snapshot reasons (mirrors writeFile's actor). */
  readonly actor?: string;
}

export interface BulkWriteFailure {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

export interface BulkWritePayload {
  readonly written: number;
  readonly skipped: number;
  /** Writes that produced a persisted classification report. */
  readonly classified: number;
  /** Per-file error aggregation (partial success report). */
  readonly failures: ReadonlyArray<BulkWriteFailure>;
}

export interface DuplicateGroup {
  readonly blobHash: string;
  readonly byteSize: number;
  readonly paths: ReadonlyArray<string>;
}

export interface DedupeReportPayload {
  readonly duplicateGroups: ReadonlyArray<DuplicateGroup>;
  /** Sum over groups of (referenceCount - 1) * byteSize. */
  readonly wastedBytes: number;
}

export interface ManifestEntry {
  readonly path: string;
  readonly size: number;
  readonly mime: string | null;
  readonly sha256: string | null;
}

export interface ExportTreePayload {
  readonly fileCount: number;
  readonly totalBytes: number;
  readonly manifest: ReadonlyArray<ManifestEntry>;
}

export interface ExtensionStat {
  readonly count: number;
  readonly bytes: number;
}

export interface NodeTimeExtremum {
  readonly path: string;
  readonly updatedAt: string;
}

export interface TreeStatsPayload {
  readonly files: number;
  readonly directories: number;
  readonly totalBytes: number;
  readonly byExtension: Record<string, ExtensionStat>;
  readonly largest: ReadonlyArray<{ readonly path: string; readonly size: number }>;
  readonly oldest: NodeTimeExtremum | null;
  readonly newest: NodeTimeExtremum | null;
}

export interface ClassificationFilter {
  readonly category?: string;
  readonly language?: string;
  readonly minRisk?: number;
  readonly limit?: number;
}

export interface ClassifiedFileHit {
  readonly path: string;
  readonly category: string;
  readonly language: string;
  readonly riskScore: number;
  readonly byteSize: number;
}

// ---------------------------------------------------------------------------
// Tunables
// ---------------------------------------------------------------------------

/** copyTree refuses subtrees larger than this (whole-batch INVALID_INPUT). */
const MAX_COPY_NODES = 2000;
/** bulkWrite refuses batches larger than this (whole-batch INVALID_INPUT). */
const MAX_BULK_WRITE_FILES = 200;
/** treeStats: how many entries the `largest` leaderboard carries. */
const LARGEST_LIMIT = 10;
/** searchByClassification: default and maximum result count. */
const DEFAULT_SEARCH_LIMIT = 100;
const MAX_SEARCH_LIMIT = 500;
/** Transaction budgets: big tree walks get a wider window than single ops. */
const TREE_TX_OPTIONS = { timeout: 60_000, maxWait: 10_000 } as const;
const NODE_TX_OPTIONS = { timeout: 30_000, maxWait: 10_000 } as const;

// ---------------------------------------------------------------------------
// Zod input schemas (mirror the shared API vocabulary primitives)
// ---------------------------------------------------------------------------

const copyTreeSchema = z.object({
  workspaceId: idSchema,
  fromPath: pathSchema,
  toPath: pathSchema,
  overwrite: z.boolean().default(false),
});

const moveTreeSchema = z.object({
  workspaceId: idSchema,
  fromPath: pathSchema,
  toPath: pathSchema,
});

const bulkWriteFileSchema = z.object({
  path: pathSchema,
  text: z.string().max(4 * 1024 * 1024).optional(),
  base64: z.string().max(8 * 1024 * 1024).optional(),
});

const bulkWriteSchema = z.object({
  workspaceId: idSchema,
  files: z.array(bulkWriteFileSchema).min(1).max(MAX_BULK_WRITE_FILES),
  skipExisting: z.boolean().default(false),
  origin: z.enum(VFS_ORIGINS).default('user_upload'),
  actor: z.string().min(1).max(120).default('system'),
});

const classificationFilterSchema = z.object({
  category: z.string().min(1).max(64).optional(),
  language: z.string().min(1).max(64).optional(),
  minRisk: z.number().int().min(0).max(100).optional(),
  limit: z.number().int().min(1).max(MAX_SEARCH_LIMIT).default(DEFAULT_SEARCH_LIMIT),
});

/** Structural slice of a zod failure accepted by invalidFromZod (version-proof). */
interface ZodIssueLike {
  readonly path: ReadonlyArray<PropertyKey>;
  readonly message: string;
}

/** Map the first zod issue onto a typed INVALID_INPUT DomainError. */
function invalidFromZod(label: string, issues: ReadonlyArray<ZodIssueLike>): DomainError {
  const first = issues[0];
  if (first === undefined) {
    return Errors.invalidInput(`${label} failed validation.`, label);
  }
  const field = first.path.length === 0 ? label : `${label}.${first.path.map(String).join('.')}`;
  return Errors.invalidInput(`${label}: ${first.message}`, field);
}

/** Single-argument guards for the (workspaceId, path) shaped operations. */
function validateWorkspaceId(value: string): Result<string> {
  const parsed = idSchema.safeParse(value);
  return parsed.success ? ok(parsed.data) : err(Errors.invalidInput('workspaceId must be 1-64 characters.', 'workspaceId'));
}

function validateMountPath(value: string): Result<string> {
  const parsed = pathSchema.safeParse(value);
  return parsed.success ? ok(parsed.data) : err(invalidFromZod('path', parsed.error.issues));
}

// ---------------------------------------------------------------------------
// Workspace gates (mirror read-write.ts, whose gate is module-private)
// ---------------------------------------------------------------------------

interface WorkspaceGate {
  readonly id: string;
  readonly slug: string;
}

/** Write gate: existence, archive state and access mode — before any write. */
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
  return ok({ id: workspace.id, slug: workspace.slug });
}

/** Read gate: workspace existence only. */
async function requireWorkspace(workspaceId: string): Promise<Result<{ id: string }>> {
  const workspace = await repo().workspace.findUnique({ where: { id: workspaceId }, select: { id: true } });
  if (workspace === null) return err(Errors.notFound('Workspace', workspaceId));
  return ok(workspace);
}

// ---------------------------------------------------------------------------
// copyTree — deep copy sharing content-addressed blobs
// ---------------------------------------------------------------------------

/**
 * Deep-copy a file or directory subtree.
 *
 * Blob sharing: FileBlob rows are content-addressed (SHA-256 primary key, see
 * blobs.ts) and VfsNode rows reference them by `blobId` — a copy therefore
 * creates new NODES that CONNECT to the same blob rows; no content is
 * duplicated and `bytes` reports the logical size, not new storage.
 *
 * Classification: the classifier is deterministic on (fileName, bytes). For
 * copied nodes the name and blob are identical, so the FileClassification
 * row is duplicated instead of re-running the pipeline. The one exception is
 * a single-file copy whose target NAME differs (extension-driven MIME could
 * change); that case re-runs the real classifier over the shared blob.
 *
 * Destination semantics (cp-style):
 *   * Directory source → `toPath` is the new subtree root. An existing
 *     destination DIRECTORY is merged into; an existing destination FILE is
 *     a CONFLICT error.
 *   * File source → `toPath` is the destination file path, unless `toPath`
 *     names an existing directory, in which case the file is copied INTO it.
 *   * Existing destination files: overwritten when `overwrite` is true,
 *     otherwise skipped (counted in `skipped`). Nested type conflicts (a
 *     needed directory slot occupied by a file, or vice versa) skip that
 *     subtree and count its nodes as skipped.
 *   * `overwrite: true` over existing destination content captures a
 *     pre-mutation snapshot of the destination subtree inside the copy
 *     transaction (pre-mutation snapshot).
 *
 * Caps: refuses subtrees over 2000 nodes with INVALID_INPUT.
 */
export async function copyTree(input: CopyTreeInput): Promise<Result<CopyTreePayload>> {
  const parsed = copyTreeSchema.safeParse(input);
  if (!parsed.success) return err(invalidFromZod('copyTree', parsed.error.issues));
  const { workspaceId, overwrite } = parsed.data;

  const fromResult = assertSafePath(parsed.data.fromPath);
  if (!fromResult.ok) return fromResult;
  const toResult = assertSafePath(parsed.data.toPath);
  if (!toResult.ok) return toResult;
  const from = fromResult.value;

  return guardVfs(async () => {
    const gate = await gateWorkspaceForWrite(workspaceId);
    if (!gate.ok) return gate;

    const source = await findNode(workspaceId, from);
    if (source === null) return err(Errors.notFound('File or directory', from));

    // Resolve the destination root: file sources copy INTO an existing
    // directory target (cp semantics); directory sources merge onto one.
    let targetPath = toResult.value;
    if (!source.isDirectory) {
      const toNode = await findNode(workspaceId, toResult.value);
      if (toNode !== null && toNode.isDirectory) {
        const joined = joinPath(toResult.value, basename(from));
        const normalized = assertSafePath(joined);
        if (!normalized.ok) return normalized;
        targetPath = normalized.value;
      }
    }

    if (from === targetPath) {
      return err(
        domainError('CONFLICT', `Source and target paths are identical ('${from}').`, { details: { path: from } }),
      );
    }
    if (isWithin(from, targetPath)) {
      return err(
        domainError('CONFLICT', `Cannot copy '${from}' into its own subtree ('${targetPath}').`, {
          details: { from, to: targetPath },
        }),
      );
    }

    const parentPath = dirname(targetPath);
    const parent = await findNode(workspaceId, parentPath);
    if (parent === null || !parent.isDirectory) {
      return err(Errors.notFound('Target parent directory', parentPath));
    }

    const existingTarget = await findNode(workspaceId, targetPath);
    if (existingTarget !== null && source.isDirectory && !existingTarget.isDirectory) {
      return err(
        domainError('CONFLICT', `'${targetPath}' already exists as a file and cannot hold a directory tree.`, {
          details: { path: targetPath },
        }),
      );
    }

    // collectSubtree is sorted by stored path (depth-first, parents first),
    // so a node's destination parent is always materialized before the node.
    const subtree = await collectSubtree(source);
    if (subtree.length > MAX_COPY_NODES) {
      return err(
        Errors.invalidInput(
          `copyTree refuses subtrees larger than ${MAX_COPY_NODES} nodes (source has ${subtree.length}).`,
          'fromPath',
        ),
      );
    }

    const fromStored = source.path;
    const targetStoredRoot = toStoredPath(workspaceId, targetPath);
    const fileIds = subtree.filter((node) => !node.isDirectory).map((node) => node.id);

    return repo().$transaction(
      async (tx) => {
        // guard: only when this copy destroys prior destination content.
        if (overwrite && existingTarget !== null) {
          await createSnapshotInTx(tx, {
            workspaceId,
            runId: null,
            trigger: 'pre_mutation',
            reason: `bulk.copyTree:${from} -> ${targetPath}`,
            paths: [targetPath],
          });
        }

        const classificationRows = await tx.fileClassification.findMany({
          where: { nodeId: { in: fileIds } },
        });
        const classificationByNodeId = new Map<string, FileClassification>(
          classificationRows.map((row) => [row.nodeId, row]),
        );

        let copied = 0;
        let skipped = 0;
        let bytes = 0;
        // Destination node id per SOURCE node id (created or merged-into).
        const destIdBySourceId = new Map<string, string>();
        // Stored-path prefixes of skipped subtrees (type conflicts).
        const skippedPrefixes: string[] = [];

        for (const node of subtree) {
          const relative = node.path.slice(fromStored.length);
          const destStored = `${targetStoredRoot}${relative}`;
          if (skippedPrefixes.some((prefix) => destStored.startsWith(prefix))) {
            skipped += 1;
            continue;
          }
          // The destination root can be renamed (single-file copy); nested
          // nodes always keep their source name.
          const destName = relative === '' ? basename(targetPath) : node.name;
          const destParentId =
            relative === '' ? parent.id : destIdBySourceId.get(node.parentId ?? '') ?? null;
          if (destParentId === null) {
            // Parent was skipped (type conflict) — defensive; skip subtree.
            skippedPrefixes.push(`${destStored}/`);
            skipped += 1;
            continue;
          }

          const existing = await tx.vfsNode.findUnique({ where: { path: destStored } });

          if (node.isDirectory) {
            if (existing === null) {
              const created = await tx.vfsNode.create({
                data: {
                  workspaceId,
                  parentId: destParentId,
                  name: destName,
                  path: destStored,
                  isDirectory: true,
                  byteSize: 0,
                  origin: node.origin,
                },
              });
              destIdBySourceId.set(node.id, created.id);
              copied += 1;
            } else if (existing.isDirectory) {
              // Merge into the existing directory skeleton.
              destIdBySourceId.set(node.id, existing.id);
            } else {
              // A file occupies the directory slot: skip this subtree.
              skippedPrefixes.push(`${destStored}/`);
              skipped += 1;
            }
            continue;
          }

          // File node.
          if (existing !== null && existing.isDirectory) {
            skippedPrefixes.push(`${destStored}/`);
            skipped += 1;
            continue;
          }
          if (existing !== null && !overwrite) {
            skipped += 1;
            continue;
          }

          // Blob reference copy: content-addressed blobs are shared, never
          // duplicated — this mirrors the blobId link attachFileContent
          // establishes (blobs.ts dedupes on sha256; a reference copy just
          // points a second node at the same immutable row).
          const written: VfsNode =
            existing === null
              ? await tx.vfsNode.create({
                  data: {
                    workspaceId,
                    parentId: destParentId,
                    name: destName,
                    path: destStored,
                    isDirectory: false,
                    byteSize: node.byteSize,
                    origin: node.origin,
                    blobId: node.blobId,
                  },
                })
              : await tx.vfsNode.update({
                  where: { id: existing.id },
                  data: { blobId: node.blobId, byteSize: node.byteSize, origin: node.origin },
                });
          destIdBySourceId.set(node.id, written.id);
          copied += 1;
          bytes += node.byteSize;

          // Classification: duplicate the source row when the (name, blob)
          // pair is unchanged; re-run the classifier when the copy renamed
          // the file (extension → MIME can differ).
          const sourceClassification = classificationByNodeId.get(node.id) ?? null;
          if (node.blobId !== null && sourceClassification !== null && destName === node.name) {
            const duplicated = {
              nodeId: written.id,
              blobSha256: sourceClassification.blobSha256,
              mimeType: sourceClassification.mimeType,
              structuralKind: sourceClassification.structuralKind,
              semanticCategory: sourceClassification.semanticCategory,
              language: sourceClassification.language,
              framework: sourceClassification.framework,
              entropy: sourceClassification.entropy,
              riskScore: sourceClassification.riskScore,
              confidence: sourceClassification.confidence,
              resultJson: sourceClassification.resultJson,
            };
            await tx.fileClassification.upsert({
              where: { nodeId: written.id },
              create: duplicated,
              update: duplicated,
            });
          } else if (node.blobId !== null) {
            const blob = await tx.fileBlob.findUnique({ where: { id: node.blobId } });
            if (blob !== null) {
              await classifyAndPersist(
                tx,
                written.id,
                destName,
                new Uint8Array(blob.content),
                blob.sha256,
              );
            }
          }
        }

        await tx.workspace.update({ where: { id: workspaceId }, data: { lastActiveAt: vfsNow() } });
        return ok({ copied, skipped, bytes });
      },
      TREE_TX_OPTIONS,
    );
  });
}

// ---------------------------------------------------------------------------
// moveTree — subtree move/rename with node counts
// ---------------------------------------------------------------------------

/**
 * Move or rename a subtree. Delegates to moveSubtree (nodes.ts), which
 * performs the parent reparenting as a single UPDATE on the moved root
 * (path + name + parent) followed by a recursive walk that recomputes every
 * descendant's stored path — the exact semantics moveNode exposes, but
 * returning the count of moved nodes instead of a node summary.
 *
 * Mirrors moveNode's guards: the workspace root cannot move, source and
 * target must differ, a node cannot move into its own subtree, the target
 * must not exist and its parent directory must. When the moved subtree
 * contains files, a pre-mutation snapshot is captured inside the move
 * transaction (pre-mutation snapshot).
 */
export async function moveTree(input: MoveTreeInput): Promise<Result<MoveTreePayload>> {
  const parsed = moveTreeSchema.safeParse(input);
  if (!parsed.success) return err(invalidFromZod('moveTree', parsed.error.issues));
  const { workspaceId } = parsed.data;

  const fromResult = assertSafePath(parsed.data.fromPath);
  if (!fromResult.ok) return fromResult;
  const toResult = assertSafePath(parsed.data.toPath);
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
      return err(domainError('ALREADY_EXISTS', `'${to}' already exists.`, { details: { path: to } }));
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
            reason: `bulk.moveTree:${from} -> ${to}`,
            paths: [from],
          });
        }
        const moved = await moveSubtree(node, parentPath, basename(to), tx);
        if (!moved.ok) return moved;
        await tx.workspace.update({ where: { id: workspaceId }, data: { lastActiveAt: vfsNow() } });
        return ok({ moved: subtree.length });
      },
      NODE_TX_OPTIONS,
    );
  });
}

// ---------------------------------------------------------------------------
// deleteTree — always-recursive subtree delete with node counts
// ---------------------------------------------------------------------------

/**
 * Delete a file or directory subtree (recursive by definition — this is the
 * bulk form of deleteNode with `recursive: true`). The workspace root cannot
 * be deleted. When the subtree contains any file content, a pre-mutation
 * snapshot is captured inside the deletion transaction (
 * snapshot-then-run). Returns the total number of removed nodes and how many
 * of them were directories.
 */
export async function deleteTree(workspaceId: string, path: string): Promise<Result<DeleteTreePayload>> {
  const idCheck = validateWorkspaceId(workspaceId);
  if (!idCheck.ok) return idCheck;
  const pathCheck = validateMountPath(path);
  if (!pathCheck.ok) return pathCheck;

  const pathResult = assertSafePath(path);
  if (!pathResult.ok) return pathResult;
  const userPath = pathResult.value;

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
        const hasFiles = subtree.some((member) => !member.isDirectory);
        if (hasFiles) {
          await createSnapshotInTx(tx, {
            workspaceId,
            runId: null,
            trigger: 'pre_mutation',
            reason: `bulk.deleteTree:${userPath}`,
            paths: [userPath],
          });
        }
        await tx.vfsNode.deleteMany({ where: { id: { in: subtree.map((member) => member.id) } } });
        await tx.workspace.update({ where: { id: workspaceId }, data: { lastActiveAt: vfsNow() } });
        const directories = subtree.filter((member) => member.isDirectory).length;
        return ok({ deleted: subtree.length, directories });
      },
      NODE_TX_OPTIONS,
    );
  });
}

// ---------------------------------------------------------------------------
// bulkWrite — batched writes through the write path
// ---------------------------------------------------------------------------

/**
 * Write a batch of files (cap 200 per batch). Every file is routed through
 * the existing `writeFile` path (read-write.ts), so the full contract holds
 * per file: workspace gating, payload validation, the 32 MiB byte cap,
 * pre-mutation snapshots on overwrite, content-addressable blob
 * storage and classify-on-write via the classifier bridge — exactly what the
 * files API does for a single upload.
 *
 * Partial success is first-class: the batch gate (existence / archived /
 * read-only) and the batch cap fail the WHOLE call, but per-file failures are
 * aggregated into `failures` while the rest of the batch completes.
 * `classified` counts writes that produced a persisted classification report.
 */
export async function bulkWrite(
  workspaceId: string,
  files: ReadonlyArray<BulkWriteFile>,
  opts: BulkWriteOptions = {},
): Promise<Result<BulkWritePayload>> {
  const origin: (typeof VFS_ORIGINS)[number] = opts.origin ?? 'user_upload';
  const actor = opts.actor !== undefined && opts.actor.trim().length > 0 ? opts.actor.trim() : 'system';
  const parsed = bulkWriteSchema.safeParse({
    workspaceId,
    files,
    skipExisting: opts.skipExisting ?? false,
    origin,
    actor,
  });
  if (!parsed.success) return err(invalidFromZod('bulkWrite', parsed.error.issues));

  return guardVfs(async () => {
    // Fail the whole batch before writing anything when the workspace itself
    // rejects writes (otherwise every file would fail with the same error).
    const gate = await gateWorkspaceForWrite(workspaceId);
    if (!gate.ok) return gate;

    let written = 0;
    let skipped = 0;
    let classified = 0;
    const failures: BulkWriteFailure[] = [];

    for (const file of parsed.data.files) {
      if (parsed.data.skipExisting) {
        const existing = await findNode(workspaceId, file.path);
        if (existing !== null) {
          skipped += 1;
          continue;
        }
      }
      const result = await writeFile({
        workspaceId,
        path: file.path,
        text: file.text,
        base64: file.base64,
        origin: parsed.data.origin,
        actor: parsed.data.actor,
      });
      if (result.ok) {
        written += 1;
        if (result.value.classification !== null) classified += 1;
      } else {
        failures.push({ path: file.path, code: result.error.code, message: result.error.message });
      }
    }

    return ok({ written, skipped, classified, failures });
  });
}

// ---------------------------------------------------------------------------
// dedupeReport — blobs referenced more than once in a workspace
// ---------------------------------------------------------------------------

/**
 * Report FileBlobs referenced by more than one VfsNode within a workspace,
 * grouped by blob hash. Because the store is content-addressed, multiple
 * references are not a storage bug — but `wastedBytes` ((refs - 1) * size,
 * summed) quantifies how many bytes the user would save by deduplicating
 * their inputs before upload. Paths are user-facing and sorted per group.
 */
export async function dedupeReport(workspaceId: string): Promise<Result<DedupeReportPayload>> {
  const idCheck = validateWorkspaceId(workspaceId);
  if (!idCheck.ok) return idCheck;

  return guardVfs(async () => {
    const workspace = await requireWorkspace(workspaceId);
    if (!workspace.ok) return workspace;

    const nodes = await repo().vfsNode.findMany({
      where: { workspaceId, blobId: { not: null } },
    });

    const pathsByBlobId = new Map<string, string[]>();
    const blobByBlobId = new Map<string, { sha256: string; byteSize: number }>();
    for (const node of nodes) {
      if (node.blobId === null) continue;
      const blob = await repo().fileBlob.findUnique({ where: { id: node.blobId } });
      if (blob === null) continue;
      const paths = pathsByBlobId.get(node.blobId) ?? [];
      paths.push(toUserPath(workspaceId, node.path));
      pathsByBlobId.set(node.blobId, paths);
      blobByBlobId.set(node.blobId, { sha256: blob.sha256, byteSize: blob.byteSize });
    }

    const groups: DuplicateGroup[] = [];
    let wastedBytes = 0;
    for (const [blobId, paths] of pathsByBlobId) {
      if (paths.length < 2) continue;
      const blob = blobByBlobId.get(blobId);
      if (blob === undefined) continue;
      const sorted = [...paths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      groups.push({ blobHash: blob.sha256, byteSize: blob.byteSize, paths: sorted });
      wastedBytes += (paths.length - 1) * blob.byteSize;
    }
    groups.sort((a, b) => {
      const aWasted = (a.paths.length - 1) * a.byteSize;
      const bWasted = (b.paths.length - 1) * b.byteSize;
      if (aWasted !== bWasted) return bWasted - aWasted;
      return a.blobHash < b.blobHash ? -1 : a.blobHash > b.blobHash ? 1 : 0;
    });

    return ok({ duplicateGroups: groups, wastedBytes });
  });
}

// ---------------------------------------------------------------------------
// exportTree — manifest listing (NOT content)
// ---------------------------------------------------------------------------

/**
 * Produce a manifest of every file under a subtree: user path, byte size,
 * promoted MIME type (from FileClassification) and the blob SHA-256. This is
 * an INDEX, not a data export — byte content lives in the content-addressed
 * blob store and streaming it out (zip, tar, resumable download) is the ops
 * exporter's job. The manifest is exactly what such an exporter needs to
 * plan, verify (sha256) and price a content export.
 */
export async function exportTree(workspaceId: string, path: string): Promise<Result<ExportTreePayload>> {
  const idCheck = validateWorkspaceId(workspaceId);
  if (!idCheck.ok) return idCheck;
  const pathCheck = validateMountPath(path);
  if (!pathCheck.ok) return pathCheck;

  const pathResult = assertSafePath(path);
  if (!pathResult.ok) return pathResult;
  const userPath = pathResult.value;

  return guardVfs(async () => {
    const workspace = await requireWorkspace(workspaceId);
    if (!workspace.ok) return workspace;

    const node = await findNode(workspaceId, userPath);
    if (node === null) return err(Errors.notFound('File or directory', userPath));

    if (!node.isDirectory) {
      const fresh = await repo().vfsNode.findUnique({
        where: { id: node.id },
        include: { classification: true, blob: true },
      });
      if (fresh === null) return err(Errors.notFound('File', userPath));
      return ok({
        fileCount: 1,
        totalBytes: fresh.byteSize,
        manifest: [
          {
            path: toUserPath(workspaceId, fresh.path),
            size: fresh.byteSize,
            mime: fresh.classification?.mimeType ?? null,
            sha256: fresh.blob?.sha256 ?? null,
          },
        ],
      });
    }

    const rows = await repo().vfsNode.findMany({
      where: { workspaceId, isDirectory: false, path: { startsWith: `${node.path}/` } },
      include: { classification: true, blob: true },
    });
    rows.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

    const manifest: ManifestEntry[] = rows.map((row) => ({
      path: toUserPath(workspaceId, row.path),
      size: row.byteSize,
      mime: row.classification?.mimeType ?? null,
      sha256: row.blob?.sha256 ?? null,
    }));
    const totalBytes = manifest.reduce((sum, entry) => sum + entry.size, 0);
    return ok({ fileCount: manifest.length, totalBytes, manifest });
  });
}

// ---------------------------------------------------------------------------
// treeStats — subtree census
// ---------------------------------------------------------------------------

/**
 * Census a subtree: file/directory counts, total logical bytes, a
 * per-extension breakdown (count + bytes; extension-less files under
 * '(none)'), the top-10 largest files, and the oldest/newest file nodes by
 * updatedAt (content-bearing nodes only — directory timestamps track
 * structural edits, not content). Null oldest/newest when the subtree holds
 * no files.
 */
export async function treeStats(workspaceId: string, path: string): Promise<Result<TreeStatsPayload>> {
  const idCheck = validateWorkspaceId(workspaceId);
  if (!idCheck.ok) return idCheck;
  const pathCheck = validateMountPath(path);
  if (!pathCheck.ok) return pathCheck;

  const pathResult = assertSafePath(path);
  if (!pathResult.ok) return pathResult;
  const userPath = pathResult.value;

  return guardVfs(async () => {
    const workspace = await requireWorkspace(workspaceId);
    if (!workspace.ok) return workspace;

    const node = await findNode(workspaceId, userPath);
    if (node === null) return err(Errors.notFound('File or directory', userPath));

    const subtree = await collectSubtree(node);
    const files = subtree.filter((member) => !member.isDirectory);
    const directories = subtree.length - files.length;
    const totalBytes = files.reduce((sum, file) => sum + file.byteSize, 0);

    const byExtension: Record<string, ExtensionStat> = {};
    for (const file of files) {
      const userFilePath = toUserPath(workspaceId, file.path);
      const extension = extname(userFilePath);
      const key = extension.length === 0 ? '(none)' : extension;
      const current = byExtension[key] ?? { count: 0, bytes: 0 };
      byExtension[key] = { count: current.count + 1, bytes: current.bytes + file.byteSize };
    }

    const largest = [...files]
      .sort((a, b) => (b.byteSize !== a.byteSize ? b.byteSize - a.byteSize : a.path < b.path ? -1 : 1))
      .slice(0, LARGEST_LIMIT)
      .map((file) => ({ path: toUserPath(workspaceId, file.path), size: file.byteSize }));

    const byOldest = [...files].sort((a, b) =>
      a.updatedAt.getTime() !== b.updatedAt.getTime()
        ? a.updatedAt.getTime() - b.updatedAt.getTime()
        : a.path < b.path
          ? -1
          : 1,
    );
    const oldest: NodeTimeExtremum | null =
      byOldest[0] !== undefined
        ? { path: toUserPath(workspaceId, byOldest[0].path), updatedAt: byOldest[0].updatedAt.toISOString() }
        : null;
    const newest: NodeTimeExtremum | null =
      byOldest.length > 0 && byOldest[byOldest.length - 1] !== undefined
        ? {
            path: toUserPath(workspaceId, byOldest[byOldest.length - 1].path),
            updatedAt: byOldest[byOldest.length - 1].updatedAt.toISOString(),
          }
        : null;

    return ok({ files: files.length, directories, totalBytes, byExtension, largest, oldest, newest });
  });
}

// ---------------------------------------------------------------------------
// searchByClassification — files joined through FileClassification rows
// ---------------------------------------------------------------------------

/**
 * Find files by their persisted classification (the promoted columns the
 * classifier bridge writes on every content write): semantic category
 * ('code', 'config', 'data', ...), programming language (as classified —
 * non-code files carry an empty string and never match a language filter),
 * and/or a minimum risk score (0..100, gte). Results carry the file path,
 * category, language, risk score and byte size, ordered by risk score
 * descending then path ascending, capped by `limit` (default 100, max 500).
 */
export async function searchByClassification(
  workspaceId: string,
  filter: ClassificationFilter = {},
): Promise<Result<ReadonlyArray<ClassifiedFileHit>>> {
  const idCheck = validateWorkspaceId(workspaceId);
  if (!idCheck.ok) return idCheck;
  const parsed = classificationFilterSchema.safeParse(filter);
  if (!parsed.success) return err(invalidFromZod('searchByClassification', parsed.error.issues));

  return guardVfs(async () => {
    const workspace = await requireWorkspace(workspaceId);
    if (!workspace.ok) return workspace;

    const fileNodes = await repo().vfsNode.findMany({ where: { workspaceId, isDirectory: false } });
    const nodeById = new Map(fileNodes.map((node) => [node.id, node] as const));
    const rows = await repo().fileClassification.findMany();
    const hits: ClassifiedFileHit[] = [];
    for (const row of rows) {
      const node = nodeById.get(row.nodeId);
      if (node === undefined) continue;
      if (parsed.data.category !== undefined && row.semanticCategory !== parsed.data.category) continue;
      if (parsed.data.language !== undefined && row.language !== parsed.data.language) continue;
      if (parsed.data.minRisk !== undefined && row.riskScore < parsed.data.minRisk) continue;
      hits.push({
        path: toUserPath(workspaceId, node.path),
        category: row.semanticCategory,
        language: row.language,
        riskScore: row.riskScore,
        byteSize: node.byteSize,
      });
    }
    // Stable secondary ordering by path within equal risk scores.
    hits.sort((a, b) => (a.riskScore !== b.riskScore ? b.riskScore - a.riskScore : a.path < b.path ? -1 : 1));
    return ok(hits.slice(0, parsed.data.limit));
  });
}

// ---------------------------------------------------------------------------
// The bulk facade
// ---------------------------------------------------------------------------

/**
 * Bulk VFS operations for agent tools and operator workflows. All methods
 * are Result-typed, zod-validated at the boundary, and honor the 
 * snapshot-then-run contract wherever prior content can be destroyed.
 */
export const bulk = {
  copyTree,
  moveTree,
  deleteTree,
  bulkWrite,
  dedupeReport,
  exportTree,
  treeStats,
  searchByClassification,
} as const;
