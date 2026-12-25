// Champion store: persists champion genomes + evaluation history across
// engine restarts (conventions: Store interface; built on FileCheckpointStore
// payloads with integrity checksums).

import type { ScoredGenome, WorkflowGenome, WorkflowEvaluation } from '../types.js';
import type { CheckpointStore } from '../checkpoints.js';

export interface ChampionRecord {
  readonly genome: WorkflowGenome;
  readonly evaluation: WorkflowEvaluation;
  readonly fitness: number;
  readonly installedAt: number;
}

export interface ChampionStore {
  saveChampion(genome: WorkflowGenome, evaluation: WorkflowEvaluation, fitness: number): ChampionRecord;
  loadChampion(): ChampionRecord | undefined;
  history(): readonly ChampionRecord[];
  clear(): void;
}

export interface ChampionStorePayload {
  readonly current?: ChampionRecord;
  readonly history: readonly ChampionRecord[];
}

export class CheckpointChampionStore implements ChampionStore {
  private payload: ChampionStorePayload;
  private readonly maxHistory: number;

  constructor(
    private readonly checkpoints: CheckpointStore,
    private readonly key = 'l3-champion',
    options: { maxHistory?: number } = {},
  ) {
    this.maxHistory = options.maxHistory ?? 20;
    this.payload = { history: [] };
    const restored = checkpoints.load(this.key, 'current');
    if (restored && isPayload(restored.payload)) {
      this.payload = restored.payload;
    }
  }

  saveChampion(genome: WorkflowGenome, evaluation: WorkflowEvaluation, fitness: number): ChampionRecord {
    const record: ChampionRecord = { genome, evaluation, fitness, installedAt: Date.now() };
    this.payload = {
      current: record,
      history: [...this.payload.history, record].slice(-this.maxHistory),
    };
    this.checkpoints.save(this.key, 'current', this.payload);
    return record;
  }

  loadChampion(): ChampionRecord | undefined {
    return this.payload.current;
  }

  history(): readonly ChampionRecord[] {
    return [...this.payload.history];
  }

  /** Fitness trend over the retained history (slope per installed champion). */
  trend(): number {
    const h = this.payload.history;
    if (h.length < 2) return 0;
    const first = h[0]!.fitness;
    const last = h.at(-1)!.fitness;
    return (last - first) / (h.length - 1);
  }

  clear(): void {
    this.payload = { history: [] };
    this.checkpoints.save(this.key, 'current', this.payload);
  }
}

function isPayload(value: unknown): value is ChampionStorePayload {
  const v = value as ChampionStorePayload;
  return Array.isArray(v?.history);
}

/** In-memory champion store for tests. */
export class MemoryChampionStore implements ChampionStore {
  private readonly records: ChampionRecord[] = [];
  private current?: ChampionRecord;

  saveChampion(genome: WorkflowGenome, evaluation: WorkflowEvaluation, fitness: number): ChampionRecord {
    const record: ChampionRecord = { genome, evaluation, fitness, installedAt: Date.now() };
    this.records.push(record);
    this.current = record;
    return record;
  }

  loadChampion(): ChampionRecord | undefined {
    return this.current;
  }

  history(): readonly ChampionRecord[] {
    return [...this.records];
  }

  trend(): number {
    if (this.records.length < 2) return 0;
    return (this.records.at(-1)!.fitness - this.records[0]!.fitness) / (this.records.length - 1);
  }

  clear(): void {
    this.records.length = 0;
    this.current = undefined;
  }
}

/** Compare a new champion against the stored one; returns upgrade decision. */
export function shouldReplaceChampion(
  stored: ChampionRecord | undefined,
  candidate: ScoredGenome,
  epsilon = 1e-4,
): { replace: boolean; reason: string } {
  if (!stored) return { replace: true, reason: 'no incumbent champion' };
  if (candidate.fitness > stored.fitness + epsilon) {
    return { replace: true, reason: `fitness ${candidate.fitness.toFixed(4)} > incumbent ${stored.fitness.toFixed(4)}` };
  }
  if (candidate.evaluation.score > stored.evaluation.score + epsilon &&
      candidate.evaluation.tokensPerTask <= stored.evaluation.tokensPerTask) {
    return { replace: true, reason: 'equal-or-better quality at equal-or-lower cost' };
  }
  return { replace: false, reason: `incumbent retains lead (${stored.fitness.toFixed(4)} vs ${candidate.fitness.toFixed(4)})` };
}
