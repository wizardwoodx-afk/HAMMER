/**
 * Dataset export manifest: the sha256-addressed index of every file a build
 * produced (records / SFT / DPO / chat per split, quarantine, stats,
 * curriculum) plus the run config and seed. Deterministic by construction —
 * no timestamps — so the same seed regenerates a byte-identical manifest,
 * and `dataset validate <dir>` can verify integrity offline.
 */
import { canonicalize } from '../../core/utils/canonical.js';
import { sha256, sha256Short } from '../../core/utils/crypto.js';
import type { SplitName } from './splits.js';

export type DatasetFileKind = 'records' | 'sft' | 'dpo' | 'chat' | 'quarantine' | 'stats' | 'curriculum';

export interface DatasetFileEntry {
  readonly file: string;
  readonly kind: DatasetFileKind;
  readonly split?: SplitName;
  readonly records: number;
  readonly sha256: string;
  readonly bytes: number;
}

/** Options recorded in the manifest for reproducibility. */
export interface DatasetExportConfig {
  readonly seed: string;
  readonly categories: readonly string[];
  readonly modes: readonly string[];
  readonly splits: Readonly<Record<SplitName, number>>;
  readonly sftStyles: readonly string[];
  readonly chatStyles: readonly string[];
  readonly includePairs: boolean;
  readonly maxRecords?: number;
}

export interface DatasetTotals {
  readonly records: number;
  readonly pairs: number;
  readonly chatRecords: number;
  readonly quarantined: number;
  readonly curriculumGroups: number;
  readonly splits: Readonly<Record<SplitName, number>>;
}

export interface DatasetManifest {
  readonly version: 1;
  readonly datasetId: string;
  readonly seed: string;
  readonly config: DatasetExportConfig;
  /** Anchor of the generation manifest (template provenance). */
  readonly generationManifestHash: string;
  readonly totals: DatasetTotals;
  readonly files: readonly DatasetFileEntry[];
  /** sha256 over the canonicalized file entries — dataset content identity. */
  readonly contentHash: string;
}

/** Hash of the file-entry list (sorted by file name for stability). */
export function computeContentHash(files: readonly DatasetFileEntry[]): string {
  const sorted = [...files].sort((a, b) => (a.file < b.file ? -1 : 1));
  return sha256(canonicalize(sorted.map(({ file, sha256: fileHash, records }) => ({ file, sha256: fileHash, records }))));
}

/** Assemble the manifest; `datasetId` derives from the content hash. */
export function buildDatasetManifest(input: {
  seed: string;
  config: DatasetExportConfig;
  generationManifestHash: string;
  totals: DatasetTotals;
  files: readonly DatasetFileEntry[];
}): DatasetManifest {
  const contentHash = computeContentHash(input.files);
  return {
    version: 1,
    datasetId: `ds_${sha256Short(contentHash, 8)}`,
    seed: input.seed,
    config: input.config,
    generationManifestHash: input.generationManifestHash,
    totals: input.totals,
    files: input.files,
    contentHash,
  };
}

/** Manifest file name inside a dataset directory. */
export const MANIFEST_FILE = 'manifest.json';
