// Local contracts and repository ports for the virtual filesystem.
//
// Result values use the engine's shared envelope with a wire DomainError
// default. Persistence is reached only through the VfsRepository port below;
// no module owns a database client. Ports are unbound until a caller binds an
// implementation, which keeps the engine importable in isolation.

import type { DomainError } from '../shared/wireErrors';
import type { Result as SharedResult } from '../shared/result';

export type Result<T, E = DomainError> = SharedResult<T, E>;
export { err, ok } from '../shared/result';
export type { Err, Ok } from '../shared/result';
export { domainError, Errors } from '../shared/wireErrors';
export type { DomainError } from '../shared/wireErrors';

// ---------------------------------------------------------------------------
// Row shapes
// ---------------------------------------------------------------------------

export interface WorkspaceRow {
  id: string;
  name: string;
  slug: string;
  description: string;
  accessMode: string;
  enforcementMode: string;
  isArchived: boolean;
  lastActiveAt: Date;
  createdAt: Date;
}

export interface WorkspaceBudgetRow {
  workspaceId: string;
}

export interface VfsNodeRow {
  id: string;
  workspaceId: string;
  parentId: string | null;
  name: string;
  path: string;
  isDirectory: boolean;
  byteSize: number;
  blobId: string | null;
  origin: string;
  updatedAt: Date;
  createdAt: Date;
}

export interface FileBlobRow {
  id: string;
  sha256: string;
  byteSize: number;
  content: Uint8Array;
}

export interface FileClassificationRow {
  nodeId: string;
  blobSha256: string;
  mimeType: string;
  structuralKind: string;
  semanticCategory: string;
  language: string;
  framework: string;
  entropy: number;
  riskScore: number;
  confidence: number;
  resultJson: string;
}

export interface SnapshotRow {
  id: string;
  workspaceId: string;
  runId: string | null;
  trigger: string;
  reason: string;
  fileCount: number;
  totalBytes: number;
  createdAt: Date;
}

export interface SnapshotEntryRow {
  id: string;
  snapshotId: string;
  path: string;
  isDirectory: boolean;
  wasDeleted: boolean;
  byteSize: number;
  blobId: string | null;
}

/** Node row with the optional joined rows used by listings and reads. */
export type ClassifiableNode = VfsNodeRow & {
  classification?: FileClassificationRow | null;
  blob?: FileBlobRow | null;
};

/** Snapshot row with its entry manifest attached. */
export type SnapshotWithEntries = SnapshotRow & { entries: SnapshotEntryRow[] };

// Aliases used by the VFS modules for the rows above.
export type VfsNode = VfsNodeRow;
export type FileClassification = FileClassificationRow;
export type Workspace = WorkspaceRow;
export type WorkspaceBudget = WorkspaceBudgetRow;
export type Snapshot = SnapshotRow;
export type SnapshotEntry = SnapshotEntryRow;

// ---------------------------------------------------------------------------
// Query shapes (a deliberately small subset of a relational query API)
// ---------------------------------------------------------------------------

export interface PathStartsWith {
  startsWith: string;
}

export interface NotNull {
  not: null;
}

export interface VfsNodeWhere {
  id?: string;
  workspaceId?: string;
  parentId?: string | null;
  path?: string | PathStartsWith;
  isDirectory?: boolean;
  blobId?: string | null | NotNull;
}

export interface VfsNodeQuery {
  where?: VfsNodeWhere;
  include?: { classification?: boolean; blob?: boolean };
}

export interface VfsNodeCreateData {
  workspaceId: string;
  parentId?: string | null;
  name: string;
  path: string;
  isDirectory: boolean;
  byteSize: number;
  origin: string;
  blobId?: string | null;
}

export interface VfsNodeUpdateData {
  name?: string;
  parentId?: string;
  path?: string;
  isDirectory?: boolean;
  byteSize?: number;
  blobId?: string | null;
  origin?: string;
}

export interface WorkspaceWhere {
  id?: string;
  slug?: string;
}

export interface BlobWhere {
  id?: string;
  sha256?: string;
}

export interface ClassificationWhere {
  nodeId?: string | { in: string[] };
}

export interface SnapshotWhere {
  workspaceId?: string;
}

// ---------------------------------------------------------------------------
// Repository port
// ---------------------------------------------------------------------------

export interface VfsRepository {
  workspace: {
    findUnique(args: {
      where: WorkspaceWhere;
      select?: { id?: boolean };
    }): Promise<WorkspaceRow | null>;
    findMany(): Promise<WorkspaceRow[]>;
    create(args: {
      data: Omit<WorkspaceRow, 'id' | 'createdAt' | 'lastActiveAt'> &
        Partial<Pick<WorkspaceRow, 'createdAt' | 'lastActiveAt'>>;
    }): Promise<WorkspaceRow>;
    update(args: {
      where: { id: string };
      data: Partial<WorkspaceRow>;
    }): Promise<WorkspaceRow>;
  };
  workspaceBudget: {
    findUnique(args: { where: { workspaceId: string } }): Promise<WorkspaceBudgetRow | null>;
    create(args: { data: { workspaceId: string } }): Promise<WorkspaceBudgetRow>;
  };
  vfsNode: {
    findUnique(args: { where: { id?: string; path?: string }; include?: VfsNodeQuery['include'] }): Promise<ClassifiableNode | null>;
    findMany(args?: VfsNodeQuery): Promise<ClassifiableNode[]>;
    count(args?: { where?: VfsNodeWhere }): Promise<number>;
    create(args: { data: VfsNodeCreateData }): Promise<VfsNodeRow>;
    update(args: { where: { id: string }; data: VfsNodeUpdateData }): Promise<VfsNodeRow>;
    deleteMany(args: { where: { id: { in: string[] } } }): Promise<{ count: number }>;
    aggregate(args: {
      where?: VfsNodeWhere;
      _count: { _all: true };
      _sum: { byteSize: true };
    }): Promise<{ _count: { _all: number }; _sum: { byteSize: number } }>;
    groupBy(args: {
      by: ['parentId'];
      where?: VfsNodeWhere;
      _count: { _all: true };
    }): Promise<Array<{ parentId: string | null; _count: { _all: number } }>>;
  };
  fileBlob: {
    findUnique(args: { where: BlobWhere }): Promise<FileBlobRow | null>;
    create(args: {
      data: { sha256: string; byteSize: number; content: Uint8Array };
    }): Promise<FileBlobRow>;
  };
  fileClassification: {
    findUnique(args: { where: { nodeId: string } }): Promise<FileClassificationRow | null>;
    findMany(args?: { where?: ClassificationWhere }): Promise<FileClassificationRow[]>;
    upsert(args: {
      where: { nodeId: string };
      create: FileClassificationRow;
      update: FileClassificationRow;
    }): Promise<FileClassificationRow>;
  };
  snapshot: {
    findUnique(args: {
      where: { id: string };
      include?: { entries?: boolean };
      select?: { id?: boolean };
    }): Promise<SnapshotWithEntries | null>;
    findMany(args?: {
      where?: SnapshotWhere;
      include?: { entries?: boolean };
      orderBy?: Array<{ createdAt?: 'desc' | 'asc'; id?: 'desc' | 'asc' }>;
      take?: number;
    }): Promise<SnapshotWithEntries[]>;
    create(args: {
      data: {
        workspaceId: string;
        runId: string | null;
        trigger: string;
        reason: string;
        fileCount: number;
        totalBytes: number;
      };
    }): Promise<SnapshotRow>;
    delete(args: { where: { id: string } }): Promise<void>;
  };
  snapshotEntry: {
    createMany(args: {
      data: Array<Omit<SnapshotEntryRow, 'id'>>;
    }): Promise<{ count: number }>;
  };
  snapshotBlob: {
    createMany(args: {
      data: Array<{ snapshotId: string; blobId: string }>;
    }): Promise<{ count: number }>;
  };
  $transaction<T>(
    fn: (tx: VfsRepository) => Promise<T>,
    options?: { timeout?: number; maxWait?: number },
  ): Promise<T>;
}

export interface VfsPorts {
  repo: VfsRepository;
  now?: () => Date;
  ids?: (prefix: string) => string;
}

let boundPorts: VfsPorts | null = null;

/** Install the repository implementation used by all VFS modules. */
export function bindVfsPorts(ports: VfsPorts): void {
  boundPorts = ports;
}

/** Clear the binding (primarily for test isolation). */
export function unbindVfsPorts(): void {
  boundPorts = null;
}

/** Read the bound ports; throws when the engine was used before binding. */
export function getVfsPorts(): VfsPorts {
  if (boundPorts === null) {
    throw new Error('VFS repository ports are not bound.');
  }
  return boundPorts;
}

/** Current time from the port, or the wall clock when no clock was supplied. */
export function vfsNow(): Date {
  const clock = boundPorts?.now;
  return clock !== undefined ? clock() : new Date();
}

/** New identifier from the port, or a local fallback sequence. */
let fallbackId = 0;
export function vfsNewId(prefix: string): string {
  const ids = boundPorts?.ids;
  if (ids !== undefined) return ids(prefix);
  fallbackId += 1;
  return `${prefix}_${fallbackId.toString(36)}`;
}
