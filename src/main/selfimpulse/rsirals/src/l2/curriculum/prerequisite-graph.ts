/**
 * Task prerequisite graph: a DAG over tasks where an edge a→b means "b builds
 * on a". The curriculum may only sample a task once all its prerequisites have
 * been passed (success-rate threshold), enabling staged curricula (easy
 * primitives before compositions — the "frontier" needs its base covered).
 * Cycle detection via iterative DFS; topological order for staged training.
 */
import { CurriculumError } from '../errors.js';

export interface PrerequisiteGraphConfig {
  /** Success rate a prerequisite task must reach to unlock dependents. */
  readonly unlockThreshold: number;
  /** Minimum attempts before a prerequisite can unlock dependents. */
  readonly minAttempts: number;
}

export const DEFAULT_PREREQUISITE_CONFIG: PrerequisiteGraphConfig = {
  unlockThreshold: 0.6,
  minAttempts: 3,
};

/**
 * Lightweight prerequisite DAG. `taskPool.ts` owns sampling; this class owns
 * reachability/unlocking semantics over task ids.
 */
export class PrerequisiteGraph {
  private readonly edges = new Map<string, Set<string>>(); // task → prerequisites
  private readonly dependents = new Map<string, Set<string>>(); // prerequisite → tasks
  private readonly progress = new Map<string, { successes: number; attempts: number }>();

  constructor(private readonly config: Partial<PrerequisiteGraphConfig> = {}) {
    this.config = { ...DEFAULT_PREREQUISITE_CONFIG, ...config };
  }

  /** Adds a task node (idempotent). */
  addTask(taskId: string): void {
    if (!this.edges.has(taskId)) this.edges.set(taskId, new Set());
    if (!this.dependents.has(taskId)) this.dependents.set(taskId, new Set());
  }

  /** Declares that `taskId` requires `prerequisiteId`. Creates nodes as needed. */
  addEdge(taskId: string, prerequisiteId: string): void {
    this.addTask(taskId);
    this.addTask(prerequisiteId);
    this.edges.get(taskId)?.add(prerequisiteId);
    this.dependents.get(prerequisiteId)?.add(taskId);
  }

  /** Removes an edge (curriculum edits). */
  removeEdge(taskId: string, prerequisiteId: string): void {
    this.edges.get(taskId)?.delete(prerequisiteId);
    this.dependents.get(prerequisiteId)?.delete(taskId);
  }

  /** Records an attempt outcome against a task. */
  recordAttempt(taskId: string, success: boolean): void {
    this.addTask(taskId);
    const p = this.progress.get(taskId) ?? { successes: 0, attempts: 0 };
    this.progress.set(taskId, { successes: p.successes + (success ? 1 : 0), attempts: p.attempts + 1 });
  }

  /** Success rate of a task (0 when unattempted). */
  successRate(taskId: string): number {
    const p = this.progress.get(taskId);
    return p === undefined || p.attempts === 0 ? 0 : p.successes / p.attempts;
  }

  /** True when the task itself has met the unlock bar (usable as a prerequisite). */
  hasPassed(taskId: string): boolean {
    const p = this.progress.get(taskId);
    const cfg = { ...DEFAULT_PREREQUISITE_CONFIG, ...this.config };
    return p !== undefined && p.attempts >= cfg.minAttempts && this.successRate(taskId) >= cfg.unlockThreshold;
  }

  /** A task is unlocked when every prerequisite has passed. */
  isUnlocked(taskId: string): boolean {
    const prerequisites = this.edges.get(taskId);
    if (prerequisites === undefined) return true;
    for (const pre of prerequisites) {
      if (!this.hasPassed(pre)) return false;
    }
    return true;
  }

  /** All currently unlocked tasks (leaf-ready set for the scheduler). */
  unlockedTasks(): readonly string[] {
    return [...this.edges.keys()].filter((id) => this.isUnlocked(id)).sort();
  }

  /** Direct prerequisites of a task (empty when none). */
  prerequisitesOf(taskId: string): readonly string[] {
    return [...(this.edges.get(taskId) ?? [])].sort();
  }

  /**
   * Cycle detection: DFS with three-color marking over prerequisite edges.
   * Returns the offending cycle path when one exists.
   */
  findCycle(): readonly string[] | undefined {
    const WHITE = 0, GRAY = 1, BLACK = 2;
    const color = new Map<string, number>();
    for (const id of this.edges.keys()) color.set(id, WHITE);
    const stack: string[] = [];
    const visit = (id: string): readonly string[] | undefined => {
      color.set(id, GRAY);
      stack.push(id);
      for (const dep of this.edges.get(id) ?? []) {
        const c = color.get(dep) ?? WHITE;
        if (c === GRAY) {
          // Found a cycle: slice the stack from the first occurrence of dep.
          const start = stack.indexOf(dep);
          return [...stack.slice(start), dep];
        }
        if (c === WHITE) {
          const cycle = visit(dep);
          if (cycle !== undefined) return cycle;
        }
      }
      stack.pop();
      color.set(id, BLACK);
      return undefined;
    };
    for (const id of this.edges.keys()) {
      if ((color.get(id) ?? WHITE) === WHITE) {
        const cycle = visit(id);
        if (cycle !== undefined) return cycle;
      }
    }
    return undefined;
  }

  /**
   * Topological stage order (Kahn's algorithm over prerequisite edges).
   * Stage k contains tasks whose prerequisites are all in earlier stages.
   * Throws CurriculumError when the graph is cyclic.
   */
  stagedOrder(): readonly (readonly string[])[] {
    const cycle = this.findCycle();
    if (cycle !== undefined) {
      throw new CurriculumError(`prerequisite graph is cyclic: ${cycle.join(' → ')}`);
    }
    const indegree = new Map<string, number>();
    for (const [task, pres] of this.edges) indegree.set(task, pres.size);
    const stages: string[][] = [];
    let ready = [...indegree.entries()].filter(([, d]) => d === 0).map(([id]) => id).sort();
    let remaining = indegree.size;
    while (remaining > 0) {
      if (ready.length === 0) throw new CurriculumError('prerequisite graph has unreachable nodes');
      stages.push(ready);
      remaining -= ready.length;
      const nextReady: string[] = [];
      for (const id of ready) {
        for (const dependent of this.dependents.get(id) ?? []) {
          const d = (indegree.get(dependent) ?? 0) - 1;
          indegree.set(dependent, d);
          if (d === 0) nextReady.push(dependent);
        }
      }
      ready = nextReady.sort();
    }
    return stages;
  }

  /** Next-stage suggestion: unlocked tasks not yet passed (the frontier). */
  frontier(): readonly string[] {
    return this.unlockedTasks().filter((id) => !this.hasPassed(id));
  }

  get nodeCount(): number { return this.edges.size; }

  /** Edge count (for compactness diagnostics). */
  get edgeCount(): number {
    let n = 0;
    for (const pres of this.edges.values()) n += pres.size;
    return n;
  }
}
