/**
 * Checkpoint persistence for the SAGE training loop: epoch snapshots (policy
 * update artifacts, metrics, RNG seeds, curriculum state) stored as JSON with
 * rotation (keepLast). Enables deterministic resume.
 */
import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { CheckpointConfig, EpochMetrics, PolicyUpdate } from '../types.js';
import { CheckpointError } from '../errors.js';
import { sha256 } from './export/jsonl-export.js';

export interface TrainingCheckpoint {
  readonly checkpointId: string;
  readonly epoch: number;
  readonly createdAt: number;
  readonly lastPolicyUpdate: PolicyUpdate | undefined;
  readonly metricsHistory: readonly EpochMetrics[];
  readonly curriculumState: Readonly<Record<string, unknown>>;
  readonly replayState: Readonly<Record<string, unknown>>;
  /** Seed to restore the deterministic RNG stream at resume. */
  readonly rngSeed: number | undefined;
  readonly manifestRefs: readonly string[];
  readonly integrity: string;
}

export interface CheckpointPayload {
  epoch: number;
  lastPolicyUpdate?: PolicyUpdate;
  metricsHistory: EpochMetrics[];
  curriculumState: Record<string, unknown>;
  replayState: Record<string, unknown>;
  rngSeed?: number;
  manifestRefs: string[];
}

export class CheckpointStore {
  constructor(private readonly config: CheckpointConfig) {}

  private filePath(epoch: number): string {
    return path.join(this.config.directory, `checkpoint-epoch-${epoch}.json`);
  }

  /** Pure serialization (unit-testable without fs). */
  serialize(payload: CheckpointPayload): TrainingCheckpoint {
    const core = {
      checkpointId: `ckpt-${payload.epoch}`,
      epoch: payload.epoch,
      createdAt: Date.now(),
      lastPolicyUpdate: payload.lastPolicyUpdate,
      metricsHistory: payload.metricsHistory,
      curriculumState: payload.curriculumState,
      replayState: payload.replayState,
      rngSeed: payload.rngSeed,
      manifestRefs: payload.manifestRefs,
    };
    const integrity = sha256(JSON.stringify(core));
    return { ...core, integrity };
  }

  async save(payload: CheckpointPayload): Promise<TrainingCheckpoint> {
    await mkdir(this.config.directory, { recursive: true });
    const checkpoint = this.serialize(payload);
    await writeFile(this.filePath(payload.epoch), JSON.stringify(checkpoint, null, 2), 'utf8');
    await this.rotate(payload.epoch);
    return checkpoint;
  }

  /** Keeps only the last `keepLast` checkpoints. */
  private async rotate(currentEpoch: number): Promise<void> {
    const files = (await readdir(this.config.directory))
      .filter((f) => f.startsWith('checkpoint-epoch-') && f.endsWith('.json'))
      .map((f) => Number(f.slice('checkpoint-epoch-'.length, -'.json'.length)))
      .filter((n) => Number.isFinite(n))
      .sort((a, b) => b - a);
    const doomed = files.filter((e) => e !== currentEpoch).slice(this.config.keepLast);
    for (const epoch of doomed) {
      await unlink(this.filePath(epoch)).catch(() => undefined);
    }
  }

  async load(epoch: number): Promise<TrainingCheckpoint> {
    const raw = await readFile(this.filePath(epoch), 'utf8').catch(() => {
      throw new CheckpointError(`checkpoint for epoch ${epoch} not found`);
    });
    const parsed = JSON.parse(raw) as TrainingCheckpoint;
    const { integrity, ...core } = parsed;
    if (sha256(JSON.stringify(core)) !== integrity) {
      throw new CheckpointError(`checkpoint ${parsed.checkpointId} failed integrity check`);
    }
    return parsed;
  }

  /** Latest checkpoint epoch on disk (or undefined). */
  async latestEpoch(): Promise<number | undefined> {
    try {
      const files = await readdir(this.config.directory);
      const epochs = files
        .filter((f) => f.startsWith('checkpoint-epoch-') && f.endsWith('.json'))
        .map((f) => Number(f.slice('checkpoint-epoch-'.length, -'.json'.length)))
        .filter((n) => Number.isFinite(n))
        .sort((a, b) => b - a);
      return epochs[0];
    } catch {
      return undefined;
    }
  }
}
