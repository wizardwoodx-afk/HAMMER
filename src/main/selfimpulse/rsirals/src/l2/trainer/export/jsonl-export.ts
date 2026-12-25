/**
 * DPO JSONL export writer + SFT JSONL export writer. Emits dataset artifacts
 * (JSONL, one record per line) consumed by infra/model-client for offline
 * preference/imitation training. Includes SHA-256 manifest entries so the
 * trainer can reference exports reproducibly (CheckpointConfig / ExportConfig).
 */
import { createHash } from 'node:crypto';
import { mkdir, writeFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { DPOPair, ExportManifestEntry, SFTExample } from '../../types.js';
import { DPOPairSchema, SFTExampleSchema } from '../../schemas.js';
import { TrainingLoopError } from '../../errors.js';

export interface JsonlWriterOptions {
  directory: string;
  /** Prefix, e.g. 'dpo-epoch-3'. */
  fileStem: string;
}

/** Serializes a validated record list to a JSONL string. */
export function serializeJsonl(records: readonly unknown[]): string {
  return records.map((r) => JSON.stringify(r)).join('\n') + (records.length > 0 ? '\n' : '');
}

/** Sha-256 of a payload (manifest integrity). */
export function sha256(payload: string): string {
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

/**
 * File-backed JSONL writer. Pure serialization is separated from the side
 * effect so tests verify records without touching disk.
 */
export class JsonlExportWriter {
  constructor(private readonly opts: JsonlWriterOptions) {}

  /** Pure: validates + serializes DPO pairs; throws on schema violation. */
  serializeDpo(pairs: readonly DPOPair[]): { payload: string; count: number } {
    for (const p of pairs) {
      const parsed = DPOPairSchema.safeParse(p);
      if (!parsed.success) {
        throw new TrainingLoopError(`invalid DPO pair ${p.pairId}: ${parsed.error.message}`);
      }
    }
    return { payload: serializeJsonl(pairs), count: pairs.length };
  }

  /** Pure: validates + serializes SFT examples. */
  serializeSft(examples: readonly SFTExample[]): { payload: string; count: number } {
    for (const e of examples) {
      const parsed = SFTExampleSchema.safeParse(e);
      if (!parsed.success) {
        throw new TrainingLoopError(`invalid SFT example ${e.exampleId}: ${parsed.error.message}`);
      }
    }
    return { payload: serializeJsonl(examples), count: examples.length };
  }

  /** Writes the JSONL file and returns a manifest entry. */
  async write(kind: ExportManifestEntry['kind'], payload: string, count: number): Promise<ExportManifestEntry> {
    const dir = this.opts.directory;
    await mkdir(dir, { recursive: true });
    const fileName = `${this.opts.fileStem}.jsonl`;
    const filePath = path.join(dir, fileName);
    await writeFile(filePath, payload, 'utf8');
    const bytes = (await stat(filePath)).size;
    return {
      path: filePath,
      kind,
      records: count,
      bytes,
      sha256: sha256(payload),
      createdAt: Date.now(),
    };
  }
}

/**
 * Builds DPO pairs for export from scored group candidates, delegating pair
 * construction to rejection-sampler and enforcing the per-epoch cap.
 */
export function assembleDpoExport(
  pairs: readonly DPOPair[],
  maxPairsPerEpoch: number,
): readonly DPOPair[] {
  // Deduplicate identical chosen/rejected combinations across groups.
  const seen = new Set<string>();
  const out: DPOPair[] = [];
  for (const p of pairs) {
    const key = `${p.taskId}|${p.chosenReward}|${p.rejectedReward}|${hashTurns(p.chosen)}|${hashTurns(p.rejected)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p);
    if (out.length >= maxPairsPerEpoch) break;
  }
  return out;
}

/** SFT export: only winning trajectories above the reward threshold. */
export function assembleSftExport(
  scored: readonly { trajectoryId: string; taskId: string; turns: SFTExample['turns']; reward: number; skillsUsed: readonly string[] }[],
  minReward: number,
  maxExamples: number,
): readonly SFTExample[] {
  const eligible = scored
    .filter((s) => s.reward >= minReward)
    .sort((a, b) => b.reward - a.reward)
    .slice(0, maxExamples);
  return eligible.map((s) => ({
    exampleId: `sft:${s.trajectoryId}`,
    taskId: s.taskId,
    turns: s.turns,
    reward: s.reward,
    skillsUsed: [...s.skillsUsed],
  }));
}

function hashTurns(turns: readonly { role: string; content: string }[]): string {
  return sha256(turns.map((t) => `${t.role}:${t.content}`).join('\n')).slice(0, 16);
}
