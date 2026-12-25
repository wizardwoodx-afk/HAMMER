import type { SubagentRun } from '@shared/types'
import { snapshotRun, type SubagentRunStore } from './runStore'

/** Keep a task's rail bounded even under repeated delegation. */
export const MAX_RUNS_PER_TASK = 8
/** Keep the in-memory history bounded across the whole app session. */
export const MAX_RUNS_TOTAL = 100

/**
 * In-memory registry of observed sub-agent runs, backed by an optional
 * durable store.
 *
 * "Thread-safe enough for Electron main": every mutation here is a synchronous
 * operation on a Map, and the main process is single-threaded between awaits.
 * The runner updates a run from one continuation at a time, so no locking is
 * needed. Abort controllers are kept beside the runs so `cancel` can stop an
 * in-flight provider call, not just flip a label.
 *
 * Durability is a write-behind: mutations stay synchronous and each change is
 * queued to the store. Evicting a run from the bounded rail does NOT delete its
 * durable record, so an evicted run can still be loaded and resumed by id;
 * only deleting the whole task forgets its records.
 */
export class SubagentRegistry {
  private readonly byId = new Map<string, SubagentRun>()
  /** Insertion order, oldest first. Used for deterministic eviction. */
  private readonly order: string[] = []
  private readonly controllers = new Map<string, AbortController>()
  private readonly writes = new Set<Promise<void>>()

  constructor(private readonly store?: SubagentRunStore) {}

  /** Record a new run, evicting the oldest runs if either cap is exceeded. */
  add(run: SubagentRun): SubagentRun {
    this.byId.set(run.id, run)
    if (!this.order.includes(run.id)) this.order.push(run.id)

    // Per-task cap first: one busy task must not crowd out every other task.
    const sameTask = this.order.filter((id) => this.byId.get(id)?.taskId === run.taskId)
    for (const id of sameTask.slice(0, Math.max(0, sameTask.length - MAX_RUNS_PER_TASK))) {
      if (id !== run.id) this.removeId(id)
    }

    // Global cap. The run just added is always the newest, so it is never the
    // one evicted here.
    while (this.order.length > MAX_RUNS_TOTAL) {
      const oldest = this.order[0]
      if (oldest === run.id && this.order.length > 1) this.removeId(this.order[1])
      else this.removeId(oldest)
    }
    this.persist(run)
    return run
  }

  get(id: string): SubagentRun | undefined {
    return this.byId.get(id)
  }

  /**
   * Read one run by id, from memory or from the durable store. A run the rail
   * evicted (or a previous app session wrote) is hydrated back into memory so
   * it can be inspected, cancelled or resumed under the same id.
   */
  async load(id: string): Promise<SubagentRun | undefined> {
    const live = this.byId.get(id)
    if (live) return { ...live }
    const stored = await this.store?.load(id)
    if (!stored) return undefined
    // Hydrate without evicting anything: the caps apply to new runs, and a
    // resumed run must not push a live one out just by being read.
    this.byId.set(stored.id, stored)
    if (!this.order.includes(stored.id)) this.order.push(stored.id)
    return { ...stored }
  }

  /** Runs for one task, oldest first (newest last), as copies; without a task,
      every run is returned — an empty task id means "all" to a caller that has
      no one task yet. */
  list(taskId?: string): SubagentRun[] {
    return this.order
      .map((id) => this.byId.get(id))
      .filter((run): run is SubagentRun => Boolean(run) && (taskId === undefined || taskId === '' || run!.taskId === taskId))
      .map((run) => ({ ...run }))
  }

  update(id: string, patch: Partial<SubagentRun>): SubagentRun | undefined {
    const run = this.byId.get(id)
    if (!run) return undefined
    Object.assign(run, patch)
    this.persist(run)
    return { ...run }
  }

  registerController(id: string, controller: AbortController): void {
    this.controllers.set(id, controller)
  }

  releaseController(id: string): void {
    this.controllers.delete(id)
  }

  /** True while this process holds a live abort controller for the run. */
  hasController(id: string): boolean {
    return this.controllers.has(id)
  }

  isCancelled(id: string): boolean {
    return this.byId.get(id)?.status === 'cancelled' || this.controllers.get(id)?.signal.aborted === true
  }

  /**
   * Stop a running sub-agent. Aborts its provider call and marks the run
   * cancelled. Returns false when the id is unknown or already terminal.
   */
  cancel(id: string): boolean {
    const run = this.byId.get(id)
    if (!run) return false
    const controller = this.controllers.get(id)
    if (controller && !controller.signal.aborted) controller.abort()
    if (run.status !== 'running') return false
    this.update(id, { status: 'cancelled', endedAt: new Date().toISOString() })
    return true
  }

  removeForTask(taskId: string): void {
    for (const id of [...this.order]) {
      if (this.byId.get(id)?.taskId === taskId) this.removeId(id)
    }
    // The task is gone, so its durable records are forgotten too. The write is
    // tracked so `flush` can wait for it.
    if (this.store) this.track(this.store.removeForTask(taskId))
  }

  /** Wait for every queued durable write to settle. */
  async flush(): Promise<void> {
    while (this.writes.size > 0) {
      await Promise.all([...this.writes])
    }
  }

  /** Abort every in-flight run and close the registry (used on service dispose). */
  dispose(): void {
    for (const id of [...this.order]) {
      const run = this.byId.get(id)
      const controller = this.controllers.get(id)
      if (controller && !controller.signal.aborted) controller.abort()
      if (run?.status === 'running') {
        this.update(id, { status: 'cancelled', endedAt: new Date().toISOString() })
      }
    }
    this.controllers.clear()
  }

  get size(): number {
    return this.byId.size
  }

  private persist(run: SubagentRun): void {
    if (!this.store) return
    this.track(this.store.save(snapshotRun(run)))
  }

  private track(write: Promise<void>): void {
    // A failed durable write must not take the process down or surface as an
    // unhandled rejection: the in-memory run is still correct, and the next
    // successful write replaces the file.
    const settled = write.catch((error) => {
      console.error(
        '[subagents] durable run write failed:',
        error instanceof Error ? error.message : error
      )
    })
    this.writes.add(settled)
    void settled.finally(() => this.writes.delete(settled))
  }

  private removeId(id: string): void {
    const controller = this.controllers.get(id)
    if (controller && !controller.signal.aborted) controller.abort()
    this.controllers.delete(id)
    this.byId.delete(id)
    const index = this.order.indexOf(id)
    if (index >= 0) this.order.splice(index, 1)
  }
}
