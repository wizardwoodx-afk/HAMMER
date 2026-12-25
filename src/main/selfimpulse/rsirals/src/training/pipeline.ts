/**
 * The dataset build pipeline: discover modules → generate (seeded, parallel
 * batches) → validate + quarantine → dedupe → preference pairs → curriculum
 * groups → stats → export splits + manifest. Fully offline and
 * deterministic: identical (modules, seed, options) produce byte-identical
 * dataset directories. Progress flows through the typed callback and, when
 * provided, the core EventBus topic 'training.dataset.progress'.
 *
 * Reading a prebuilt corpus goes through `loadTrainingDataset`, which resolves
 * the dataset root from an explicit option, RSIRALS_DATASET_ROOT, a dataset
 * config file, or the RSIRALS archive default (see dataset-root.ts). The
 * multi-MB JSONL corpus is intentionally not vendored in this repository.
 */
import type { EventBus } from '../core/eventbus/index.js';
import { resolveTrainingDatasetRoot, type TrainingDatasetRootOptions } from './dataset-root.js';
import { loadDataset, type LoadedDataset } from './export/reader.js';
import { buildCurriculumGroups } from './curriculum.js';
import { buildPreferencePairs } from './generator/preference.js';
import { GeneratorRegistry, type GenerationProgressEvent } from './generator/registry.js';
import type { GenerationManifest } from './generator/manifest.js';
import { discoverBuiltinModules } from './modules/index.js';
import type { TrainingContentModule } from './module.js';
import { buildChatExport, type ChatStyle } from './export/chat.js';
import {
  DEFAULT_SPLIT_FRACTIONS,
  type SplitFractions,
} from './export/splits.js';
import { writeDataset } from './export/writer.js';
import type { DatasetManifest, DatasetFileEntry } from './export/manifest.js';
import type { SftStyle } from './export/sft.js';
import type { TrainingPiiScannerPort } from './validation/pii-scan.js';
import { DatasetValidator } from './validation/validator.js';
import type { QuarantineEntry } from './validation/types.js';
import { computeDatasetStats, type DatasetStats } from './stats/compute.js';
import type { ChatFormatRecord, DatasetCategory, DatasetMode, DatasetRecord, PreferencePairRecord } from './schema.js';
import type { CurriculumGroup } from './schema.js';

/** Pipeline-level progress events (registry events are forwarded verbatim). */
export type DatasetProgressEvent =
  | GenerationProgressEvent
  | { readonly type: 'phase'; readonly phase: 'generate' | 'validate' | 'pairs' | 'curriculum' | 'stats' | 'export' }
  | { readonly type: 'validated'; readonly accepted: number; readonly quarantined: number }
  | { readonly type: 'exported'; readonly files: number; readonly datasetId: string };

export interface DatasetBuildOptions {
  readonly outDir: string;
  readonly seed: string | number;
  /** Content modules to use (default: built-in reference modules). */
  readonly modules?: readonly TrainingContentModule[];
  readonly categories?: readonly DatasetCategory[];
  readonly modes?: readonly DatasetMode[];
  /** Cap on accepted records (--count); deterministic category-major selection. */
  readonly maxRecords?: number;
  readonly splits?: SplitFractions;
  readonly sftStyles?: readonly SftStyle[];
  readonly chatStyles?: readonly ChatStyle[];
  readonly includePairs?: boolean;
  readonly includeChat?: boolean;
  readonly piiScanner?: TrainingPiiScannerPort;
  readonly dedupeThreshold?: number;
  readonly signal?: AbortSignal;
  readonly onProgress?: (event: DatasetProgressEvent) => void;
  /** Optional core EventBus; progress events are forwarded to 'training.dataset.progress'. */
  readonly bus?: EventBus;
}

export interface DatasetBuildResult {
  readonly dir: string;
  readonly manifest: DatasetManifest;
  readonly generationManifest: GenerationManifest;
  readonly stats: DatasetStats;
  readonly records: readonly DatasetRecord[];
  readonly pairs: readonly PreferencePairRecord[];
  readonly chats: readonly ChatFormatRecord[];
  readonly quarantines: readonly QuarantineEntry[];
  readonly curriculum: readonly CurriculumGroup[];
  readonly files: readonly DatasetFileEntry[];
  readonly splitRecords: Readonly<Record<'train' | 'val' | 'test', readonly DatasetRecord[]>>;
}

/** Deterministic record cap: category-major order, then restore generation order. */
function capRecords(records: readonly DatasetRecord[], maxRecords: number): DatasetRecord[] {
  if (records.length <= maxRecords) return [...records];
  const orderOf = new Map(records.map((r, i) => [r.id, i]));
  const selected = [...records]
    .sort((a, b) => (a.category < b.category ? -1 : a.category > b.category ? 1 : a.id < b.id ? -1 : 1))
    .slice(0, maxRecords);
  return selected.sort((a, b) => (orderOf.get(a.id) ?? 0) - (orderOf.get(b.id) ?? 0));
}

/**
 * Load the canonical agent-training-v1 corpus from the resolved dataset root.
 *
 * Root precedence (see dataset-root.ts): explicit `root` → RSIRALS_DATASET_ROOT
 * env → `datasetRoot` in a dataset config file → the RSIRALS archive copy at
 * D:\SELFIMPULSE\archive-rsirals-connectors\rsirals\datasets\agent-training-v1
 * when present. A configured-but-missing root, or no root at all, throws
 * DatasetRootError listing what was checked - never an empty dataset.
 */
export async function loadTrainingDataset(options: TrainingDatasetRootOptions = {}): Promise<LoadedDataset> {
  return loadDataset(await resolveTrainingDatasetRoot(options));
}

/** End-to-end dataset build. */
export async function buildDataset(options: DatasetBuildOptions): Promise<DatasetBuildResult> {
  const emit = (event: DatasetProgressEvent): void => {
    options.onProgress?.(event);
    if (options.bus !== undefined) {
      options.bus.publish('training.dataset.progress', event, { meta: { source: 'training.dataset' } });
    }
  };

  // 1. Generation.
  emit({ type: 'phase', phase: 'generate' });
  const registry = new GeneratorRegistry();
  const modules = options.modules ?? discoverBuiltinModules();
  for (const module of modules) registry.registerModule(module);
  const generation = await registry.generate({
    seed: options.seed,
    categories: options.categories,
    modes: options.modes,
    signal: options.signal,
    onProgress: (event) => emit(event),
  });

  // 2. Validation + quarantine + dedupe.
  emit({ type: 'phase', phase: 'validate' });
  const validator = new DatasetValidator({
    piiScanner: options.piiScanner,
    dedupe: { threshold: options.dedupeThreshold },
  });
  const validation = validator.validate(generation.records);
  const records = capRecords(validation.records, options.maxRecords ?? Number.MAX_SAFE_INTEGER);
  emit({ type: 'validated', accepted: records.length, quarantined: validation.quarantines.length });

  // 3. Preference pairs (validated for contrast against their source rubric).
  emit({ type: 'phase', phase: 'pairs' });
  const recordsById = new Map(records.map((r) => [r.id, r]));
  const allPairs = options.includePairs === false ? [] : buildPreferencePairs(records);
  const pairValidation = validator.validatePairs(allPairs, recordsById);
  const pairs = pairValidation.pairs;
  const quarantines = [...validation.quarantines, ...pairValidation.quarantines];

  // 4. Curriculum groups.
  emit({ type: 'phase', phase: 'curriculum' });
  const curriculum = buildCurriculumGroups(records);

  // 5. Stats.
  emit({ type: 'phase', phase: 'stats' });
  const stats = computeDatasetStats(records, pairs);

  // 6. Export (splits + manifest + aux artifacts).
  emit({ type: 'phase', phase: 'export' });
  const chatStyles = options.chatStyles ?? ['openai', 'anthropic'];
  const chats = options.includeChat === false ? [] : buildChatExport(records, chatStyles);
  const written = await writeDataset(
    {
      records,
      pairs,
      chats,
      quarantines,
      stats,
      curriculum,
      seed: String(options.seed),
      generationManifestHash: generation.manifest.manifestHash,
    },
    {
      outDir: options.outDir,
      splits: options.splits ?? DEFAULT_SPLIT_FRACTIONS,
      sftStyles: options.sftStyles,
      chatStyles,
      includePairs: options.includePairs ?? true,
      includeChat: options.includeChat ?? true,
      categories: options.categories,
      modes: options.modes,
      maxRecords: options.maxRecords,
    },
  );
  emit({ type: 'exported', files: written.files.length, datasetId: written.manifest.datasetId });

  return {
    dir: written.dir,
    manifest: written.manifest,
    generationManifest: generation.manifest,
    stats,
    records,
    pairs,
    chats,
    quarantines,
    curriculum,
    files: written.files,
    splitRecords: written.splits,
  };
}
