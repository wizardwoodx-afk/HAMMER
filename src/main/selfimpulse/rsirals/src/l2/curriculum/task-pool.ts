/**
 * TaskPool — managed store of rollout tasks with persistence, dedup, band
 * bookkeeping and rotation state for the curriculum scheduler. JSONL-backed
 * per CONVENTIONS (persistent state has a Store + file implementation).
 */
import { JsonlStore } from '../../core/index.js';
import type { RolloutTask, TaskStats } from '../types.js';
import { CurriculumError } from '../errors.js';

export interface TaskPoolRecord extends RolloutTask {
  readonly id: string;
  readonly addedAt: number;
  /** Manual enable/disable switch (regression gates can quarantine tasks). */
  enabled: boolean;
}

export interface TaskPoolOptions {
  directory: string;
  fileStem?: string;
  /** Tasks whose ids collide with existing ones are rejected when true. */
  rejectDuplicates: boolean;
}

interface PoolStatsEntry extends TaskStats {
  id: string;
}

/**
 * Persistent task pool. Stats live in a sidecar JSONL so curriculum state
 * survives restarts and can be checkpointed independently of the trainer.
 */
export class TaskPool {
  private readonly store: JsonlStore<TaskPoolRecord>;
  private readonly statsStore: JsonlStore<PoolStatsEntry>;
  private readonly tasks = new Map<string, TaskPoolRecord>();
  private readonly stats = new Map<string, PoolStatsEntry>();

  constructor(opts: TaskPoolOptions) {
    const stem = opts.fileStem ?? 'task-pool';
    this.store = new JsonlStore<TaskPoolRecord>({ path: `${opts.directory}/${stem}.jsonl` });
    this.statsStore = new JsonlStore<PoolStatsEntry>({ path: `${opts.directory}/${stem}-stats.jsonl` });
    this.store.open();
    this.statsStore.open();
    for (const t of this.store.list()) {
      if (!t.enabled) continue;
      this.tasks.set(t.id, t);
    }
    for (const s of this.statsStore.list()) {
      this.stats.set(s.taskId, s);
    }
  }

  /** Adds a task; duplicate ids are rejected or overwritten per options. */
  add(task: RolloutTask, opts: { rejectDuplicates?: boolean } = {}): TaskPoolRecord {
    const reject = opts.rejectDuplicates ?? true;
    if (this.tasks.has(task.id) && reject) {
      throw new CurriculumError(`task '${task.id}' already in pool`);
    }
    if (task.difficulty < 0 || task.difficulty > 1) {
      throw new CurriculumError(`task '${task.id}' difficulty must be in [0,1]`);
    }
    const record: TaskPoolRecord = {
      ...task,
      addedAt: Date.now(),
      enabled: true,
    };
    this.store.put(record);
    this.tasks.set(task.id, record);
    if (!this.stats.has(task.id)) {
      const seeded: PoolStatsEntry = {
        id: `stats-${task.id}`,
        taskId: task.id,
        domain: task.domain,
        difficulty: task.difficulty,
        successRate: task.difficulty,
        attempts: 0,
        repeats: 0,
        lastSampledAt: 0,
      };
      this.statsStore.put(seeded);
      this.stats.set(task.id, seeded);
    }
    return record;
  }

  /** Bulk add; returns the ids actually added (duplicates skipped). */
  addAll(tasks: readonly RolloutTask[]): readonly string[] {
    const added: string[] = [];
    for (const t of tasks) {
      if (this.tasks.has(t.id)) continue;
      this.add(t, { rejectDuplicates: false });
      added.push(t.id);
    }
    return added;
  }

  /** Quarantines a task (kept on disk, excluded from sampling). */
  disable(taskId: string): void {
    const record = this.tasks.get(taskId);
    if (record === undefined) return;
    record.enabled = false;
    this.store.put(record);
    this.tasks.delete(taskId);
  }

  /** Re-enables a previously disabled task. */
  enable(taskId: string): void {
    const record = this.store.get(taskId) ?? undefined;
    if (record === undefined) throw new CurriculumError(`unknown task '${taskId}'`);
    record.enabled = true;
    this.store.put(record);
    this.tasks.set(taskId, record);
  }

  all(): readonly RolloutTask[] {
    return [...this.tasks.values()];
  }

  /** Tasks of one domain, sorted by difficulty (curriculum warmup order). */
  byDomain(domain: string): readonly RolloutTask[] {
    return this.all()
      .filter((t) => t.domain === domain)
      .sort((a, b) => a.difficulty - b.difficulty);
  }

  domains(): readonly string[] {
    return [...new Set(this.all().map((t) => t.domain))];
  }

  has(taskId: string): boolean {
    return this.tasks.has(taskId);
  }

  get(taskId: string): RolloutTask | undefined {
    return this.tasks.get(taskId);
  }

  size(): number {
    return this.tasks.size;
  }

  /** Mutates and persists task stats (success EMA, attempts, repeats). */
  updateStats(taskId: string, mutate: (s: PoolStatsEntry) => void): PoolStatsEntry {
    const s = this.stats.get(taskId);
    if (s === undefined) throw new CurriculumError(`no stats for task '${taskId}'`);
    mutate(s);
    this.statsStore.put(s);
    return s;
  }

  getStats(taskId: string): PoolStatsEntry | undefined {
    return this.stats.get(taskId);
  }

  allStats(): readonly PoolStatsEntry[] {
    return [...this.stats.values()];
  }

  /** Stats snapshot for checkpointing. */
  exportStats(): readonly PoolStatsEntry[] {
    return this.allStats().map((s) => ({ ...s }));
  }

  /** Restores stats from a checkpoint (merges by taskId). */
  importStats(entries: readonly PoolStatsEntry[]): void {
    for (const s of entries) {
      this.stats.set(s.taskId, { ...s });
      this.statsStore.put(s);
    }
  }
}
