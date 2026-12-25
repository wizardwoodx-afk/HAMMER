// Public barrel for the virtual filesystem, workspace mounts and snapshots.
//
// Layout of this subsystem:
//   path-utils.ts        POSIX path algebra over the virtual mount
//   blobs.ts             content-addressable blob store and byte codecs
//   nodes.ts             node tree operations over namespaced stored paths
//   classifier-bridge.ts classification on write and stored report loading
//   workspace.ts         workspace lifecycle, budgets and stats
//   snapshots.ts         snapshot capture, restore and listing
//   search.ts            filename and content search
//   read-write.ts        read/write/move/delete operations
//   seed.ts              idempotent bootstrap seeding
//   bulk.ts              tree copies, moves, deletes and batch writes

export { listWorkspaces, getWorkspace, createWorkspace, updateWorkspace } from './workspace';

export {
  listDirectory,
  statNode,
  readFile,
  writeFile,
  createDirectory,
  deleteNode,
  moveNode,
  readNodeBytes,
} from './read-write';

export { searchWorkspace } from './search';

export {
  createSnapshot,
  restoreSnapshot,
  listSnapshots,
  getSnapshot,
  deleteSnapshot,
} from './snapshots';

export { ensureVfsSeeded } from './seed';

export type { ReadFilePayload, WriteFileInput, WriteFilePayload, ReadNodeBytesPayload } from './read-write';

export { bulk } from './bulk';
export type {
  CopyTreeInput,
  CopyTreePayload,
  MoveTreeInput,
  MoveTreePayload,
  DeleteTreePayload,
  BulkWriteFile,
  BulkWriteOptions,
  BulkWriteFailure,
  BulkWritePayload,
  DuplicateGroup,
  DedupeReportPayload,
  ManifestEntry,
  ExportTreePayload,
  ExtensionStat,
  NodeTimeExtremum,
  TreeStatsPayload,
  ClassificationFilter,
  ClassifiedFileHit,
} from './bulk';

export {
  bindVfsPorts,
  unbindVfsPorts,
  getVfsPorts,
  vfsNow,
  vfsNewId,
  ok,
  err,
  domainError,
  Errors,
} from './types';
export type { Result, DomainError, VfsPorts, VfsRepository } from './types';
export { createInMemoryVfsRepository } from './memory';
