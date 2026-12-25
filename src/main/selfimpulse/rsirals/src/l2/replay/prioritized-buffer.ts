/**
 * Prioritized experience replay over the L1 trajectory buffer (PER, Schaul et
 * al. 2016, arXiv:1511.05952): priority ∝ |advantage|^α (proportional variant),
 * importance-sampling weights annealed with β, staleness eviction so off-policy
 * samples from long-past epochs decay out. Backed by an in-memory ring.
 */
import type { CurationFilter, ReplayConfig, ReplayEntry, ReplaySample, RolloutTrajectory } from '../types.js';
import { ReplayError } from '../errors.js';
import { ReplayConfigSchema, type ReplayConfigInput, CurationFilterSpecSchema } from '../schemas.js';

export interface ReplayInsertInput {
  readonly trajectory: RolloutTrajectory;
  readonly reward: number;
  readonly advantage: number;
  readonly taskId: string;
  readonly epoch: number;
}

export class PrioritizedReplayBuffer {
  readonly config: ReplayConfig;
  private readonly entries: ReplayEntry[] = [];
  private readonly filters: CurationFilter[] = [];
  private betaStep = 0;
  private entryCounter = 0;

  constructor(configInput?: Partial<ReplayConfigInput>) {
    const parsed = ReplayConfigSchema.safeParse({ capacity: 10_000, ...configInput });
    if (!parsed.success) {
      throw new ReplayError(`invalid replay config: ${parsed.error.message}`);
    }
    this.config = parsed.data as ReplayConfig;
  }

  /**
   * Inserts a trajectory with off-policy curation filters applied first
   * (rejected entries are dropped, never stored). Returns true when stored.
   */
  insert(input: ReplayInsertInput, currentEpoch: number): boolean {
    const entry: ReplayEntry = {
      entryId: `replay-${++this.entryCounter}`,
      trajectory: input.trajectory,
      reward: input.reward,
      advantage: input.advantage,
      taskId: input.taskId,
      epoch: input.epoch,
      insertedAt: Date.now(),
      // PER proportional priority: |δ| with δ = advantage (TD-error proxy).
      priority: Math.abs(input.advantage) + 1e-6,
      staleness: Math.max(0, currentEpoch - input.epoch),
    };
    for (const f of this.filters) {
      if (!f.predicate(entry)) return false;
    }
    this.entries.push(entry);
    if (this.entries.length > this.config.capacity) {
      // Keep the freshest/highest-priority entries: sort ascending by
      // staleness (newest first), priority descending, then truncate.
      this.entries.sort((a, b) => a.staleness - b.staleness || b.priority - a.priority);
      this.entries.splice(this.config.capacity);
    }
    return true;
  }

  /** Registers a curation filter (off-policy quality gate). */
  addFilter(filter: CurationFilter): void {
    this.filters.push(filter);
  }

  /**
   * Declares filters from validated specs (schema layer) — compiled into
   * predicates so configs can travel through Zod-validated pipelines.
   */
  addFilterSpec(spec: unknown): void {
    const parsed = CurationFilterSpecSchema.safeParse(spec);
    if (!parsed.success) {
      throw new ReplayError(`invalid curation filter spec: ${parsed.error.message}`);
    }
    const s = parsed.data;
    this.addFilter({
      id: s.id,
      description: `${s.kind} filter`,
      predicate: (entry) => {
        switch (s.kind) {
          case 'min-reward':
            return entry.reward >= (s.minReward ?? 0);
          case 'max-steps':
            return entry.trajectory.turns.length <= (s.maxSteps ?? Number.MAX_SAFE_INTEGER);
          case 'exclude-status':
            return !(s.statuses ?? []).includes(entry.trajectory.status);
          case 'require-skills':
            return entry.trajectory.skillsUsed.length > 0;
          case 'advantage-quantile':
            return Math.abs(entry.advantage) >= (s.quantile ?? 0);
          default:
            return true;
        }
      },
    });
  }

  /** Samples `n` entries ∝ priority^α with annealed IS weights. */
  sample(n: number, rng: () => number = Math.random): ReplaySample {
    if (this.entries.length === 0) {
      return { entries: [], importanceWeights: [] };
    }
    const alpha = this.config.alpha;
    const priorities = this.entries.map((e) => Math.pow(e.priority, alpha));
    const total = priorities.reduce((a, p) => a + p, 0);
    const probs = priorities.map((p) => p / total);

    const picked: number[] = [];
    const used = new Set<number>();
    // Rejection sampling with an attempt cap: degenerate constant rngs must
    // terminate; remaining slots fall back to unused highest-priority entries.
    const maxAttempts = n * 8 + this.entries.length;
    for (let attempt = 0; attempt < maxAttempts && picked.length < n && used.size < this.entries.length; attempt += 1) {
      let r = rng();
      let idx = 0;
      for (; idx < probs.length; idx += 1) {
        r -= probs[idx];
        if (r <= 0) break;
      }
      idx = Math.min(idx, probs.length - 1);
      if (used.has(idx)) continue;
      used.add(idx);
      picked.push(idx);
    }
    if (picked.length < n) {
      const fallback = this.entries
        .map((e, i) => ({ i, p: priorities[i] }))
        .filter((x) => !used.has(x.i))
        .sort((a, b) => b.p - a.p);
      for (const f of fallback) {
        if (picked.length >= n) break;
        picked.push(f.i);
        used.add(f.i);
      }
    }

    const beta = this.annealedBeta();
    const maxWeight = Math.max(...picked.map((i) => weightFor(probs[i], this.entries.length, beta)), 1e-12);
    return {
      entries: picked.map((i) => this.entries[i]),
      importanceWeights: picked.map((i) => weightFor(probs[i], this.entries.length, beta) / maxWeight),
    };
  }

  /** β annealed linearly from betaStart to 1 over betaAnnealSteps. */
  private annealedBeta(): number {
    const progress = Math.min(1, this.betaStep / this.config.betaAnnealSteps);
    return this.config.betaStart + (1 - this.config.betaStart) * progress;
  }

  advanceBetaStep(): void {
    this.betaStep += 1;
  }

  /**
   * Age-based decay: multiplies priorities of entries older than maxAgeEpochs
   * and drops the fully-stale ones (off-policy curation).
   */
  decay(currentEpoch: number): number {
    const before = this.entries.length;
    for (let i = this.entries.length - 1; i >= 0; i -= 1) {
      const e = this.entries[i];
      e.staleness = Math.max(0, currentEpoch - e.epoch);
      if (e.staleness > this.config.maxAgeEpochs) {
        this.entries.splice(i, 1);
      } else if (e.staleness > 0) {
        e.priority *= Math.pow(0.5, e.staleness);
      }
    }
    return before - this.entries.length;
  }

  size(): number {
    return this.entries.length;
  }

  clear(): void {
    this.entries.length = 0;
  }

  /** Snapshot for checkpointing. */
  exportState(): Record<string, unknown> {
    return {
      size: this.entries.length,
      capacity: this.config.capacity,
      betaStep: this.betaStep,
      filters: this.filters.map((f) => f.id),
      epochs: [...new Set(this.entries.map((e) => e.epoch))],
    };
  }
}

function weightFor(p: number, n: number, beta: number): number {
  const w = Math.pow(n * Math.max(p, 1e-12), -beta);
  return Number.isFinite(w) ? w : 0;
}
