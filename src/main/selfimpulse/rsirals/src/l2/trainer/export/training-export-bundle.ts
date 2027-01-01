/**
 * Complete training-export bundle: assembles DPO pairs + SFT examples into a
 * train/validation-partitioned artifact set with a single integrity manifest
 * (record counts, sha256, split provenance) for infra/model-client consumption.
 * Papers: rejection-sampling SFT + DPO (arXiv:2305.18290); SAGE exports
 * (arXiv:2512.17102 §exp).
 */
import type { DPOPair, ExportManifestEntry, SFTExample } from '../../types.js';
import { splitDpoPairs, splitSftExamples, type SplitConfig } from './dataset-splitter.js';
import { serializeJsonl, sha256 } from './jsonl-export.js';

export interface ExportBundleInput {
  readonly epoch: number;
  readonly dpoPairs: readonly DPOPair[];
  readonly sftExamples: readonly SFTExample[];
  readonly split?: Partial<SplitConfig>;
  /** Task ids held out from training exports entirely (eval contamination guard). */
  readonly holdoutTaskIds?: readonly string[];
}

export interface ExportPartition<T> {
  readonly records: readonly T[];
  readonly payload: string;
  readonly sha256: string;
  readonly bytes: number;
}

export interface ExportBundle {
  readonly epoch: number;
  readonly dpo: { train: ExportPartition<DPOPair>; validation: ExportPartition<DPOPair> };
  readonly sft: { train: ExportPartition<SFTExample>; validation: ExportPartition<SFTExample> };
  readonly droppedHoldout: { dpoPairs: number; sftExamples: number };
  readonly integrity: {
    readonly totalRecords: number;
    readonly balanced: boolean;
    readonly issues: readonly string[];
  };
}

function partitionOf<T extends object>(records: readonly T[], serialize: (r: T) => unknown): ExportPartition<T> {
  const payload = serializeJsonl(records.map(serialize));
  return { records, payload, sha256: sha256(payload), bytes: Buffer.byteLength(payload, 'utf8') };
}

/**
 * Builds the full export bundle: filters holdout tasks, splits train/val per
 * task stratum, serializes each partition, and runs integrity checks (empty
 * partitions, chosen/rejected overlap in DPO pairs, reward sanity bounds).
 */
export function buildExportBundle(input: ExportBundleInput): ExportBundle {
  const holdout = new Set(input.holdoutTaskIds ?? []);
  const dpo = input.dpoPairs.filter((p) => !holdout.has(p.taskId));
  const sft = input.sftExamples.filter((e) => !holdout.has(e.taskId));
  const droppedHoldout = { dpoPairs: input.dpoPairs.length - dpo.length, sftExamples: input.sftExamples.length - sft.length };

  const dpoSplit = splitDpoPairs(dpo, input.split);
  const sftSplit = splitSftExamples(sft, input.split);

  const dpoSerialize = (p: DPOPair): unknown => ({
    pairId: p.pairId,
    taskId: p.taskId,
    prompt: p.prompt,
    chosen: p.chosen.map((t) => ({ role: t.role, content: t.content })),
    rejected: p.rejected.map((t) => ({ role: t.role, content: t.content })),
    chosenReward: p.chosenReward,
    rejectedReward: p.rejectedReward,
    source: p.source,
  });
  const sftSerialize = (e: SFTExample): unknown => ({
    exampleId: e.exampleId,
    taskId: e.taskId,
    turns: e.turns.map((t) => ({ role: t.role, content: t.content })),
    reward: e.reward,
    skillsUsed: e.skillsUsed,
  });

  // Integrity checks run over ALL supplied records (including holdout-dropped
  // ones) so data-quality problems are surfaced even when the offending task
  // is excluded from training partitions.
  const issues: string[] = [];
  if (dpoSplit.validation.length === 0 && dpo.length >= 2) issues.push('dpo validation partition empty');
  if (sftSplit.validation.length === 0 && sft.length >= 2) issues.push('sft validation partition empty');
  for (const p of input.dpoPairs) {
    if (p.chosenReward <= p.rejectedReward) issues.push(`dpo pair ${p.pairId} is not strictly ordered`);
  }
  for (const e of input.sftExamples) {
    if (!Number.isFinite(e.reward)) issues.push(`sft example ${e.exampleId} has non-finite reward`);
  }
  const pairIdSet = new Set(dpoSplit.train.map((p) => p.pairId));
  if (dpoSplit.validation.some((p) => pairIdSet.has(p.pairId))) issues.push('dpo pair appears in both partitions');

  const bundle: ExportBundle = {
    epoch: input.epoch,
    dpo: {
      train: partitionOf(dpoSplit.train, dpoSerialize),
      validation: partitionOf(dpoSplit.validation, dpoSerialize),
    },
    sft: {
      train: partitionOf(sftSplit.train, sftSerialize),
      validation: partitionOf(sftSplit.validation, sftSerialize),
    },
    droppedHoldout,
    integrity: {
      totalRecords: dpoSplit.train.length + dpoSplit.validation.length + sftSplit.train.length + sftSplit.validation.length,
      balanced: issues.length === 0,
      issues,
    },
  };
  return bundle;
}

/** Flattens the bundle into manifest-style entries (paths are symbolic). */
export function bundleToManifestEntries(bundle: ExportBundle): ExportManifestEntry[] {
  const entries: ExportManifestEntry[] = [];
  const add = (path: string, kind: ExportManifestEntry['kind'], partition: ExportPartition<unknown>): void => {
    const count = (partition.payload.match(/\n/g) ?? []).length;
    entries.push({ path, kind, records: count, bytes: partition.bytes, sha256: partition.sha256, createdAt: Date.now() });
  };
  add(`exports/epoch-${bundle.epoch}/dpo-train.jsonl`, 'dpo-jsonl', bundle.dpo.train);
  add(`exports/epoch-${bundle.epoch}/dpo-validation.jsonl`, 'dpo-jsonl', bundle.dpo.validation);
  add(`exports/epoch-${bundle.epoch}/sft-train.jsonl`, 'sft-jsonl', bundle.sft.train);
  add(`exports/epoch-${bundle.epoch}/sft-validation.jsonl`, 'sft-jsonl', bundle.sft.validation);
  return entries;
}
