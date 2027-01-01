/**
 * Checkpoint store for evolution-run resumability: JSONL of
 * EvolutionCheckpoint records; the latest record is the resume point.
 * Checkpoints capture iteration counters, budget snapshot, champion and
 * in-flight variant ids so a crashed run continues where it stopped.
 */
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { safeStringify } from '../../core/utils/json.js';
import { CheckpointError } from '../errors.js';
import { EvolutionCheckpointSchema, type EvolutionCheckpoint } from '../schemas.js';

export class CheckpointStore {
  private readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  /** Append a checkpoint (latest line wins on load). */
  async save(checkpoint: EvolutionCheckpoint): Promise<void> {
    const parsed = EvolutionCheckpointSchema.parse(checkpoint);
    await mkdir(dirname(this.path), { recursive: true });
    await appendFile(this.path, safeStringify(parsed) + '\n', 'utf8');
  }

  /** Load the latest valid checkpoint; null for a fresh run. */
  async load(): Promise<EvolutionCheckpoint | null> {
    let raw: string;
    try {
      raw = await readFile(this.path, 'utf8');
    } catch {
      return null;
    }
    let latest: EvolutionCheckpoint | null = null;
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (trimmed === '') continue;
      try {
        latest = EvolutionCheckpointSchema.parse(JSON.parse(trimmed));
      } catch {
        // torn tail or older schema version: keep the last valid one
      }
    }
    return latest;
  }

  /** Load or throw — for explicit resume commands. */
  async loadOrThrow(): Promise<EvolutionCheckpoint> {
    const cp = await this.load();
    if (!cp) {
      throw new CheckpointError('no checkpoint found', { path: this.path });
    }
    return cp;
  }
}

/** Build a checkpoint from loop state. */
export function makeCheckpoint(input: {
  runId: string;
  iteration: number;
  completedIterations: number;
  budget: EvolutionCheckpoint['budget'];
  championId: string;
  inFlight?: string[];
  rngState?: string;
}): EvolutionCheckpoint {
  return EvolutionCheckpointSchema.parse({
    runId: input.runId,
    iteration: input.iteration,
    completedIterations: input.completedIterations,
    budget: input.budget,
    championId: input.championId,
    inFlight: input.inFlight ?? [],
    rngState: input.rngState ?? '',
    savedAt: Date.now(),
  });
}
