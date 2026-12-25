/** Barrel for the L4 archive module (DGM variant archive, arXiv:2505.22954). */
export { BlobStore, treeDigest, type BlobStoreOptions } from './blob-store.js';
export { ArchiveStore, type ArchiveRecordLine } from './archive-store.js';
export {
  VariantArchive,
  type VariantArchiveOptions,
  type InsertVariantInput,
  type LineageNode,
} from './variant-archive.js';
export {
  VariantComparer,
  type VariantDiff,
  type DetailedVariantDiff,
  type FileChange,
  type DiffDetailOptions,
} from './compare.js';
