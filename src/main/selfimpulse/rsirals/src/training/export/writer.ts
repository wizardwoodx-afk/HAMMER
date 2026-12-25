/**
 * The dataset writer: materializes a validated dataset to disk in the
 * HuggingFace-style layout — per split: records-<split>.jsonl (canonical
 * DatasetRecords), sft-<split>.jsonl (every requested style), dpo-<split>.jsonl
 * (preference pairs whose source record is in that split — leak-free by
 * construction), chat-<split>.jsonl (openai + anthropic message arrays) — plus
 * quarantine.jsonl, stats.json, curriculum.json and the sha256-addressed
 * manifest.json. Fully deterministic: same inputs → byte-identical files.
 */
import { DatasetExportError } from '../errors.js';
import type {
  ChatFormatRecord,
  CurriculumGroup,
  DatasetRecord,
  PreferencePairRecord,
} from '../schema.js';
import type { DatasetStats } from '../stats/compute.js';
import type { QuarantineEntry } from '../validation/types.js';
import { renderChatExportLine, type ChatStyle } from './chat.js';
import { buildDpoExport } from './dpo.js';
import { writeJsonFile, writeJsonlFile, type WrittenFile } from './file-utils.js';
import { buildDatasetManifest, MANIFEST_FILE, type DatasetFileEntry, type DatasetFileKind, type DatasetManifest } from './manifest.js';
import { buildSftExport, type SftStyle } from './sft.js';
import { DEFAULT_SPLIT_FRACTIONS, splitAssignment, SPLIT_NAMES, stratifiedSplits, verifyNoLeakage, type SplitFractions } from './splits.js';

/** A validated dataset ready for export. */
export interface ExportableDataset {
  readonly records: readonly DatasetRecord[];
  readonly pairs: readonly PreferencePairRecord[];
  readonly chats: readonly ChatFormatRecord[];
  readonly quarantines: readonly QuarantineEntry[];
  readonly stats: DatasetStats;
  readonly curriculum: readonly CurriculumGroup[];
  readonly seed: string;
  readonly generationManifestHash: string;
}

export interface DatasetWriteOptions {
  readonly outDir: string;
  readonly splits?: SplitFractions;
  readonly sftStyles?: readonly SftStyle[];
  readonly chatStyles?: readonly ChatStyle[];
  readonly includePairs?: boolean;
  readonly includeChat?: boolean;
  /** Categories/modes filters recorded in the manifest config. */
  readonly categories?: readonly string[];
  readonly modes?: readonly string[];
  readonly maxRecords?: number;
}

export interface DatasetWriteResult {
  readonly dir: string;
  readonly manifest: DatasetManifest;
  readonly files: readonly DatasetFileEntry[];
  readonly splits: Readonly<Record<(typeof SPLIT_NAMES)[number], readonly DatasetRecord[]>>;
}

/** Write the full dataset; returns the manifest and file inventory. */
export async function writeDataset(
  dataset: ExportableDataset,
  options: DatasetWriteOptions,
): Promise<DatasetWriteResult> {
  const fractions = options.splits ?? DEFAULT_SPLIT_FRACTIONS;
  const sftStyles = options.sftStyles ?? ['prompt-completion', 'messages'];
  const chatStyles = options.chatStyles ?? ['openai', 'anthropic'];
  const includePairs = options.includePairs ?? true;
  const includeChat = options.includeChat ?? true;

  const splits = stratifiedSplits(dataset.records, fractions);
  const leakage = verifyNoLeakage(splits);
  if (!leakage.ok) {
    throw new DatasetExportError(
      `split leakage detected: ${leakage.violations.map((v) => `${v.kind} ${v.id} in ${v.splits.join('+')}`).join('; ')}`,
    );
  }
  const assignment = splitAssignment(dataset.records, fractions);
  const recordsById = new Map(dataset.records.map((r) => [r.id, r]));

  const written: WrittenFile[] = [];
  const entries: DatasetFileEntry[] = [];
  const push = async (name: string, kind: DatasetFileKind, split: (typeof SPLIT_NAMES)[number] | undefined, records: readonly unknown[]): Promise<void> => {
    if (records.length === 0 && kind !== 'quarantine') return; // skip empty artifacts (except quarantine, always present)
    const file = await writeJsonlFile(options.outDir, name, records);
    written.push(file);
    entries.push({ file: file.name, kind, split, records: file.records, sha256: file.sha256, bytes: file.bytes });
  };

  for (const split of SPLIT_NAMES) {
    const splitRecords = splits[split];
    await push(`records-${split}.jsonl`, 'records', split, splitRecords);
    for (const style of sftStyles) {
      await push(`sft-${style}-${split}.jsonl`, 'sft', split, buildSftExport(splitRecords, style));
    }
    if (includePairs) {
      const splitPairs = dataset.pairs.filter((p) => assignment.get(p.sourceRecordId) === split);
      await push(`dpo-${split}.jsonl`, 'dpo', split, buildDpoExport(splitPairs, recordsById));
    }
    if (includeChat) {
      for (const style of chatStyles) {
        const chatLines = dataset.chats
          .filter((c) => assignment.get(c.sourceRecordId) === split && c.style === style)
          .map(renderChatExportLine);
        await push(`chat-${style}-${split}.jsonl`, 'chat', split, chatLines);
      }
    }
  }
  await push('quarantine.jsonl', 'quarantine', undefined, dataset.quarantines);
  const statsFile = await writeJsonFile(options.outDir, 'stats.json', dataset.stats);
  entries.push({ file: statsFile.name, kind: 'stats', records: 0, sha256: statsFile.sha256, bytes: statsFile.bytes });
  const curriculumFile = await writeJsonFile(options.outDir, 'curriculum.json', dataset.curriculum);
  entries.push({ file: curriculumFile.name, kind: 'curriculum', records: 0, sha256: curriculumFile.sha256, bytes: curriculumFile.bytes });

  const manifest = buildDatasetManifest({
    seed: dataset.seed,
    config: {
      seed: dataset.seed,
      categories: [...(options.categories ?? [])].sort(),
      modes: [...(options.modes ?? [])].sort(),
      splits: {
        train: fractions.train,
        val: fractions.val,
        test: fractions.test,
      },
      sftStyles: [...sftStyles],
      chatStyles: [...chatStyles],
      includePairs,
      maxRecords: options.maxRecords,
    },
    generationManifestHash: dataset.generationManifestHash,
    totals: {
      records: dataset.records.length,
      pairs: includePairs ? dataset.pairs.length : 0,
      chatRecords: includeChat ? dataset.chats.length : 0,
      quarantined: dataset.quarantines.length,
      curriculumGroups: dataset.curriculum.length,
      splits: {
        train: splits.train.length,
        val: splits.val.length,
        test: splits.test.length,
      },
    },
    files: entries,
  });
  await writeJsonFile(options.outDir, MANIFEST_FILE, manifest);

  return {
    dir: options.outDir,
    manifest,
    files: entries,
    splits: { train: splits.train, val: splits.val, test: splits.test },
  };
}
