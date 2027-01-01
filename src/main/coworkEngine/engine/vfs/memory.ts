// In-memory implementation of the VFS repository port.
//
// It preserves the query subset the VFS modules rely on (unique lookups,
// prefix scans, joins, aggregate/group-by and transactions) so the engine can
// be exercised without a database. State lives only for the lifetime of the
// returned repository instance.

import type {
  ClassifiableNode,
  FileBlobRow,
  FileClassificationRow,
  SnapshotEntryRow,
  SnapshotRow,
  SnapshotWithEntries,
  VfsNodeQuery,
  VfsNodeRow,
  VfsNodeWhere,
  VfsRepository,
  WorkspaceBudgetRow,
  WorkspaceRow,
} from './types';
import { vfsNewId, vfsNow } from './types';

function uniqueViolation(): Error & { code: string } {
  const error = new Error('Unique constraint violation') as Error & { code: string };
  error.code = 'P2002';
  return error;
}

function matchesNode(node: VfsNodeRow, where?: VfsNodeWhere): boolean {
  if (where === undefined) return true;
  if (where.id !== undefined && node.id !== where.id) return false;
  if (where.workspaceId !== undefined && node.workspaceId !== where.workspaceId) return false;
  if (where.parentId !== undefined && node.parentId !== where.parentId) return false;
  if (where.isDirectory !== undefined && node.isDirectory !== where.isDirectory) return false;
  if (where.path !== undefined) {
    if (typeof where.path === 'string') {
      if (node.path !== where.path) return false;
    } else if (!node.path.startsWith(where.path.startsWith)) {
      return false;
    }
  }
  if (where.blobId !== undefined) {
    if (where.blobId !== null && typeof where.blobId === 'object') {
      if (node.blobId === null) return false;
    } else if (node.blobId !== where.blobId) {
      return false;
    }
  }
  return true;
}

function withJoins(
  node: VfsNodeRow,
  include: VfsNodeQuery['include'],
  classifications: Map<string, FileClassificationRow>,
  blobs: Map<string, FileBlobRow>,
): ClassifiableNode {
  const joined: ClassifiableNode = { ...node };
  if (include?.classification === true) {
    joined.classification = classifications.get(node.id) ?? null;
  }
  if (include?.blob === true) {
    joined.blob = node.blobId !== null ? blobs.get(node.blobId) ?? null : null;
  }
  return joined;
}

/** Build a fresh in-memory VFS repository. */
export function createInMemoryVfsRepository(): VfsRepository {
  const workspaces = new Map<string, WorkspaceRow>();
  const budgets = new Map<string, WorkspaceBudgetRow>();
  const nodes = new Map<string, VfsNodeRow>();
  const blobs = new Map<string, FileBlobRow>();
  const classifications = new Map<string, FileClassificationRow>();
  const snapshots = new Map<string, SnapshotRow>();
  const entries = new Map<string, SnapshotEntryRow>();
  const snapshotBlobs: Array<{ snapshotId: string; blobId: string }> = [];

  function entriesFor(snapshotId: string): SnapshotEntryRow[] {
    return [...entries.values()]
      .filter((entry) => entry.snapshotId === snapshotId)
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }

  function withEntries(snapshot: SnapshotRow): SnapshotWithEntries {
    return { ...snapshot, entries: entriesFor(snapshot.id) };
  }

  const repo: VfsRepository = {
    workspace: {
      async findUnique({ where }) {
        if (where.id !== undefined) return workspaces.get(where.id) ?? null;
        if (where.slug !== undefined) {
          return [...workspaces.values()].find((workspace) => workspace.slug === where.slug) ?? null;
        }
        return null;
      },
      async findMany() {
        return [...workspaces.values()];
      },
      async create({ data }) {
        const now = vfsNow();
        const row: WorkspaceRow = {
          ...data,
          id: vfsNewId('ws'),
          lastActiveAt: data.lastActiveAt ?? now,
          createdAt: data.createdAt ?? now,
        };
        if ([...workspaces.values()].some((workspace) => workspace.slug === row.slug)) {
          throw uniqueViolation();
        }
        workspaces.set(row.id, row);
        return { ...row };
      },
      async update({ where, data }) {
        const existing = workspaces.get(where.id);
        if (existing === undefined) throw new Error(`Workspace '${where.id}' was not found.`);
        const updated: WorkspaceRow = { ...existing, ...data };
        workspaces.set(updated.id, updated);
        return { ...updated };
      },
    },
    workspaceBudget: {
      async findUnique({ where }) {
        return budgets.get(where.workspaceId) ?? null;
      },
      async create({ data }) {
        const existing = budgets.get(data.workspaceId);
        if (existing !== undefined) throw uniqueViolation();
        const row: WorkspaceBudgetRow = { workspaceId: data.workspaceId };
        budgets.set(row.workspaceId, row);
        return { ...row };
      },
    },
    vfsNode: {
      async findUnique({ where, include }) {
        const node =
          where.id !== undefined
            ? nodes.get(where.id)
            : where.path !== undefined
              ? [...nodes.values()].find((candidate) => candidate.path === where.path)
              : undefined;
        if (node === undefined) return null;
        return withJoins(node, include, classifications, blobs);
      },
      async findMany(args) {
        return [...nodes.values()]
          .filter((node) => matchesNode(node, args?.where))
          .map((node) => withJoins(node, args?.include, classifications, blobs));
      },
      async count(args) {
        return [...nodes.values()].filter((node) => matchesNode(node, args?.where)).length;
      },
      async create({ data }) {
        if ([...nodes.values()].some((node) => node.path === data.path)) throw uniqueViolation();
        const now = vfsNow();
        const row: VfsNodeRow = {
          id: vfsNewId('node'),
          workspaceId: data.workspaceId,
          parentId: data.parentId ?? null,
          name: data.name,
          path: data.path,
          isDirectory: data.isDirectory,
          byteSize: data.byteSize,
          blobId: data.blobId ?? null,
          origin: data.origin,
          createdAt: now,
          updatedAt: now,
        };
        nodes.set(row.id, row);
        return { ...row };
      },
      async update({ where, data }) {
        const existing = nodes.get(where.id);
        if (existing === undefined) throw new Error(`Node '${where.id}' was not found.`);
        const updated: VfsNodeRow = { ...existing, ...data, updatedAt: vfsNow() };
        nodes.set(updated.id, updated);
        return { ...updated };
      },
      async deleteMany({ where }) {
        const remove = new Set(where.id.in);
        let count = 0;
        for (const id of remove) {
          if (nodes.delete(id)) count += 1;
        }
        for (const nodeId of remove) classifications.delete(nodeId);
        return { count };
      },
      async aggregate({ where, _count, _sum }) {
        const rows = [...nodes.values()].filter((node) => matchesNode(node, where));
        void _count;
        void _sum;
        return {
          _count: { _all: rows.length },
          _sum: { byteSize: rows.reduce((total, node) => total + node.byteSize, 0) },
        };
      },
      async groupBy({ by, where, _count }) {
        void by;
        void _count;
        const counts = new Map<string | null, number>();
        for (const node of [...nodes.values()].filter((candidate) => matchesNode(candidate, where))) {
          counts.set(node.parentId, (counts.get(node.parentId) ?? 0) + 1);
        }
        return [...counts.entries()].map(([parentId, count]) => ({ parentId, _count: { _all: count } }));
      },
    },
    fileBlob: {
      async findUnique({ where }) {
        if (where.sha256 !== undefined) {
          const byHash = [...blobs.values()].find((blob) => blob.sha256 === where.sha256);
          if (byHash !== undefined) return { ...byHash, content: new Uint8Array(byHash.content) };
        }
        if (where.id !== undefined) {
          const byId = blobs.get(where.id);
          if (byId !== undefined) return { ...byId, content: new Uint8Array(byId.content) };
        }
        return null;
      },
      async create({ data }) {
        if ([...blobs.values()].some((blob) => blob.sha256 === data.sha256)) throw uniqueViolation();
        const row: FileBlobRow = {
          id: vfsNewId('blob'),
          sha256: data.sha256,
          byteSize: data.byteSize,
          content: new Uint8Array(data.content),
        };
        blobs.set(row.id, row);
        return { ...row, content: new Uint8Array(row.content) };
      },
    },
    fileClassification: {
      async findUnique({ where }) {
        const row = classifications.get(where.nodeId);
        return row !== undefined ? { ...row } : null;
      },
      async findMany(args) {
        const ids = args?.where?.nodeId;
        return [...classifications.values()]
          .filter((row) => {
            if (ids === undefined) return true;
            if (typeof ids === 'string') return row.nodeId === ids;
            return ids.in.includes(row.nodeId);
          })
          .map((row) => ({ ...row }));
      },
      async upsert({ where, create, update }) {
        const existing = classifications.get(where.nodeId);
        const row = existing !== undefined ? { ...update, nodeId: where.nodeId } : { ...create, nodeId: where.nodeId };
        classifications.set(where.nodeId, row);
        return { ...row };
      },
    },
    snapshot: {
      async findUnique({ where, include }) {
        const row = snapshots.get(where.id);
        if (row === undefined) return null;
        return include?.entries === true ? withEntries(row) : { ...row, entries: [] };
      },
      async findMany(args) {
        let rows = [...snapshots.values()].filter(
          (snapshot) => args?.where?.workspaceId === undefined || snapshot.workspaceId === args.where.workspaceId,
        );
        const order = args?.orderBy ?? [];
        if (order.length > 0) {
          rows = rows.sort((a, b) => {
            for (const clause of order) {
              if (clause.createdAt !== undefined) {
                const left = a.createdAt.getTime();
                const right = b.createdAt.getTime();
                if (left !== right) return clause.createdAt === 'desc' ? right - left : left - right;
              }
              if (clause.id !== undefined && a.id !== b.id) {
                const cmp = a.id < b.id ? -1 : 1;
                return clause.id === 'desc' ? -cmp : cmp;
              }
            }
            return 0;
          });
        }
        if (args?.take !== undefined) rows = rows.slice(0, args.take);
        return rows.map((snapshot) => (args?.include?.entries === true ? withEntries(snapshot) : { ...snapshot, entries: [] }));
      },
      async create({ data }) {
        const now = vfsNow();
        const row: SnapshotRow = { ...data, id: vfsNewId('snap'), createdAt: now };
        snapshots.set(row.id, row);
        return { ...row };
      },
      async delete({ where }) {
        if (!snapshots.delete(where.id)) throw new Error(`Snapshot '${where.id}' was not found.`);
        for (const [id, entry] of entries) {
          if (entry.snapshotId === where.id) entries.delete(id);
        }
      },
    },
    snapshotEntry: {
      async createMany({ data }) {
        for (const entry of data) {
          const row: SnapshotEntryRow = { ...entry, id: vfsNewId('entry') };
          entries.set(row.id, row);
        }
        return { count: data.length };
      },
    },
    snapshotBlob: {
      async createMany({ data }) {
        snapshotBlobs.push(...data);
        return { count: data.length };
      },
    },
    async $transaction(fn) {
      return fn(repo);
    },
  };

  void snapshotBlobs;
  return repo;
}
