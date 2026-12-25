/**
 * RunController — long-running agent sessions: a task queue with priorities,
 * a per-task state machine (queued → running → completed/failed/cancelled),
 * cancellation via AbortController, JSONL checkpoint resumability, and an
 * event stream for IPC consumers (Electron main-process safe).
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { AgentTaskInput, AgentTaskResult } from '../ports.js';

/** Session/task states (explicit machine; no implicit transitions). */
export type RunState =
  | 'queued'
  | 'running'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface TrackedTask {
  readonly taskId: string;
  readonly task: AgentTaskInput;
  readonly priority: number;
  readonly enqueuedAt: number;
  state: RunState;
  startedAt?: number;
  finishedAt?: number;
  result?: AgentTaskResult;
  error?: string;
}

export interface RunEvent {
  readonly at: number;
  readonly kind:
    | 'task.enqueued'
    | 'task.started'
    | 'task.completed'
    | 'task.failed'
    | 'task.cancelled'
    | 'controller.paused'
    | 'controller.resumed'
    | 'controller.drained'
    | 'controller.stopped';
  readonly taskId?: string;
  readonly detail?: string;
}

export type RunListener = (event: RunEvent) => void;

export interface RunControllerOptions {
  /** Task executor (defaults to agent.runTask via the composition root). */
  execute: (task: AgentTaskInput, signal: AbortSignal) => Promise<AgentTaskResult>;
  /** Max concurrent tasks (default 1 — the agent loop is sequential by design). */
  concurrency?: number;
  /** Checkpoint file for resumability; null disables persistence. */
  checkpointPath?: string | null;
  /** Poll interval when idle (ms). */
  idlePollMs?: number;
}

/** Queue snapshot persisted for resume. */
export interface QueueSnapshot {
  savedAt: number;
  tasks: Array<Pick<TrackedTask, 'taskId' | 'task' | 'priority' | 'state' | 'error'>>;
}

/**
 * Deterministic task scheduler around an injected executor. State machine:
 *   queued → running → completed | failed | cancelled
 *   queued → paused → queued (resume)
 * Cancellation aborts the in-flight AbortController and marks the task.
 */
export class RunController {
  private readonly queue: TrackedTask[] = [];
  private readonly listeners = new Set<RunListener>();
  private readonly inflight = new Map<string, AbortController>();
  private readonly opts: Required<Omit<RunControllerOptions, 'checkpointPath'>> & { checkpointPath: string | null };
  private controllerState: 'idle' | 'running' | 'paused' | 'draining' | 'stopped' = 'idle';
  private seq = 0;

  constructor(opts: RunControllerOptions) {
    this.opts = {
      execute: opts.execute,
      concurrency: opts.concurrency ?? 1,
      idlePollMs: opts.idlePollMs ?? 25,
      checkpointPath: opts.checkpointPath ?? null,
    };
  }

  // ---- events -----------------------------------------------------------------

  subscribe(listener: RunListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Async iterator over the event stream (for Electron IPC piping). */
  async *stream(signal?: AbortSignal): AsyncGenerator<RunEvent, void, unknown> {
    const buffer: RunEvent[] = [];
    let wake: (() => void) | null = null;
    const unsubscribe = this.subscribe((e) => {
      buffer.push(e);
      wake?.();
      wake = null;
    });
    try {
      while (!signal?.aborted && this.controllerState !== 'stopped') {
        if (buffer.length === 0) {
          await new Promise<void>((resolve) => {
            wake = resolve;
            const t = setTimeout(resolve, this.opts.idlePollMs * 20);
            signal?.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
          });
          continue;
        }
        yield buffer.shift()!;
      }
    } finally {
      unsubscribe();
    }
  }

  private emit(kind: RunEvent['kind'], taskId?: string, detail?: string): void {
    const event: RunEvent = { at: Date.now(), kind, ...(taskId ? { taskId } : {}), ...(detail ? { detail } : {}) };
    for (const l of this.listeners) {
      try {
        l(event);
      } catch {
        // listener errors must never break the controller
      }
    }
  }

  // ---- queue ------------------------------------------------------------------

  /** Enqueue a task; higher priority runs first (stable within equal priority). */
  enqueue(task: AgentTaskInput, options: { priority?: number } = {}): string {
    if (this.controllerState === 'stopped') throw new Error('controller stopped');
    const taskId = task.taskId ?? `qtask-${++this.seq}-${Date.now().toString(36)}`;
    const tracked: TrackedTask = {
      taskId,
      task: { ...task, taskId },
      priority: options.priority ?? 0,
      enqueuedAt: Date.now(),
      state: this.controllerState === 'paused' ? 'paused' : 'queued',
    };
    this.queue.push(tracked);
    this.queue.sort((a, b) => b.priority - a.priority || a.enqueuedAt - b.enqueuedAt);
    this.emit('task.enqueued', taskId, `priority=${tracked.priority}`);
    void this.persistSnapshot();
    return taskId;
  }

  /** Current queue view (dashboards). */
  listTasks(): readonly TrackedTask[] {
    return [...this.queue];
  }

  get state(): typeof this.controllerState {
    return this.controllerState;
  }

  /** Cancel a queued or running task. */
  cancel(taskId: string, reason = 'cancelled by caller'): boolean {
    const tracked = this.queue.find((t) => t.taskId === taskId);
    if (!tracked) return false;
    if (tracked.state === 'running') {
      this.inflight.get(taskId)?.abort(new Error(reason));
    } else if (tracked.state === 'queued' || tracked.state === 'paused') {
      tracked.state = 'cancelled';
      tracked.finishedAt = Date.now();
      tracked.error = reason;
      this.emit('task.cancelled', taskId, reason);
      void this.persistSnapshot();
      return true;
    }
    return true;
  }

  /** Pause: no new tasks start; in-flight tasks finish naturally. */
  pause(): void {
    if (this.controllerState === 'running' || this.controllerState === 'idle') {
      this.controllerState = 'paused';
      for (const t of this.queue) if (t.state === 'queued') t.state = 'paused';
      this.emit('controller.paused');
    }
  }

  /** Resume processing. */
  resume(): void {
    if (this.controllerState === 'paused') {
      this.controllerState = 'idle';
      for (const t of this.queue) if (t.state === 'paused') t.state = 'queued';
      this.emit('controller.resumed');
    }
  }

  /**
   * Drain the queue until empty (or aborted). Resolves with a per-task summary.
   * Safe to call while tasks are enqueued concurrently.
   */
  async drain(signal?: AbortSignal): Promise<{ completed: number; failed: number; cancelled: number }> {
    if (this.controllerState === 'stopped') throw new Error('controller stopped');
    // A paused controller drains nothing (paused tasks never start).
    if (this.controllerState === 'paused') {
      return { completed: 0, failed: 0, cancelled: 0 };
    }
    this.controllerState = 'running';
    const totals = { completed: 0, failed: 0, cancelled: 0 };
    try {
      while (!signal?.aborted) {
        // Reap tasks cancelled while queued so callers see them in the totals.
        for (let i = this.queue.length - 1; i >= 0; i--) {
          if (this.queue[i]!.state === 'cancelled') {
            totals.cancelled++;
            this.queue.splice(i, 1);
          }
        }
        // (read via a widened snapshot: pause() may fire concurrently)
        if ((this.controllerState as string) === 'paused') break;
        const runnable = this.queue.filter((t) => t.state === 'queued');
        if (runnable.length === 0 && this.inflight.size === 0) break;
        while (this.inflight.size < this.opts.concurrency) {
          const next = this.queue.find((t) => t.state === 'queued');
          if (!next) break;
          void this.runOne(next, totals);
        }
        await sleep(this.opts.idlePollMs);
      }
    } finally {
      if (this.controllerState === 'running') this.controllerState = 'idle';
      this.emit('controller.drained', undefined, `completed=${totals.completed} failed=${totals.failed}`);
    }
    return totals;
  }

  /** Stop the controller; queued tasks remain resumable via checkpoint. */
  async stop(): Promise<void> {
    this.controllerState = 'stopped';
    for (const c of this.inflight.values()) c.abort(new Error('controller stopped'));
    this.emit('controller.stopped');
    await this.persistSnapshot();
  }

  // ---- persistence ---------------------------------------------------------------

  /** Persist the queue snapshot (only non-terminal tasks) for resume. */
  async persistSnapshot(): Promise<void> {
    const file = this.opts.checkpointPath;
    if (!file) return;
    const snapshot: QueueSnapshot = {
      savedAt: Date.now(),
      tasks: this.queue
        .filter((t) => t.state === 'queued' || t.state === 'paused' || t.state === 'running')
        .map((t) => ({ taskId: t.taskId, task: t.task, priority: t.priority, state: t.state === 'running' ? 'queued' : t.state, error: t.error })),
    };
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify(snapshot, null, 2), 'utf8');
  }

  /** Restore queued tasks from a snapshot (idempotent per taskId). */
  restoreSnapshot(snapshot: QueueSnapshot): number {
    let restored = 0;
    for (const t of snapshot.tasks) {
      if (t.state !== 'queued') continue;
      if (this.queue.some((e) => e.taskId === t.taskId)) continue;
      this.queue.push({
        taskId: t.taskId,
        task: { ...t.task, taskId: t.taskId },
        priority: t.priority,
        enqueuedAt: Date.now(),
        state: 'queued',
      });
      restored++;
    }
    this.queue.sort((a, b) => b.priority - a.priority || a.enqueuedAt - b.enqueuedAt);
    return restored;
  }

  /** Load + restore from the checkpoint file; returns restored count. */
  async resumeFromCheckpoint(): Promise<number> {
    const file = this.opts.checkpointPath;
    if (!file) return 0;
    let text: string;
    try {
      text = await fs.readFile(file, 'utf8');
    } catch {
      return 0;
    }
    const snapshot = JSON.parse(text) as QueueSnapshot;
    return this.restoreSnapshot(snapshot);
  }

  // ---- internals -------------------------------------------------------------------

  private async runOne(tracked: TrackedTask, totals: { completed: number; failed: number; cancelled: number }): Promise<void> {
    tracked.state = 'running';
    tracked.startedAt = Date.now();
    const ac = new AbortController();
    this.inflight.set(tracked.taskId, ac);
    this.emit('task.started', tracked.taskId);
    try {
      const result = await this.opts.execute(tracked.task, ac.signal);
      tracked.result = result;
      tracked.state = 'completed';
      tracked.finishedAt = Date.now();
      totals.completed++;
      this.emit('task.completed', tracked.taskId, result.outcome);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      tracked.state = ac.signal.aborted ? 'cancelled' : 'failed';
      tracked.error = message;
      tracked.finishedAt = Date.now();
      if (tracked.state === 'cancelled') {
        totals.cancelled++;
        this.emit('task.cancelled', tracked.taskId, message);
      } else {
        totals.failed++;
        this.emit('task.failed', tracked.taskId, message);
      }
    } finally {
      this.inflight.delete(tracked.taskId);
      void this.persistSnapshot();
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Convenience AbortSignal.all for callers combining external signals. */
export function linkSignals(...signals: (AbortSignal | undefined)[]): AbortSignal {
  const ac = new AbortController();
  for (const s of signals) {
    if (!s) continue;
    if (s.aborted) ac.abort(s.reason);
    else s.addEventListener('abort', () => ac.abort(s.reason), { once: true });
  }
  return ac.signal;
}
