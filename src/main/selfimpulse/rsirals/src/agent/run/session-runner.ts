/**
 * SessionRunner — the composed long-running session surface: agent +
 * RunController (task queue) + SessionStateMachine (lifecycle) +
 * SessionEventStream (IPC feed). This is the object an Electron main process
 * holds: enqueue tasks, drain, pause/resume, checkpoint/resume across
 * restarts, degrade on repeated failures, and expose one snapshot for the
 * renderer. The state machine gates task intake (fail-closed).
 */
import { RunController, type RunControllerOptions, type TrackedTask } from './run-controller.js';
import { SessionStateMachine, SessionStateError } from './session-state.js';
import { SessionEventStream, type StreamRecord } from './event-stream.js';
import type { EventBus as CoreBus } from '../../core/eventbus/bus.js';
import type { RsiralsAgent } from '../agent-core.js';
import type { AgentTaskInput } from '../ports.js';

export interface SessionRunnerOptions {
  /** The agent executing tasks. */
  agent: RsiralsAgent;
  /** Core bus (mirrored into the stream). */
  bus?: CoreBus;
  /** RunController tuning (checkpoint path, concurrency). */
  controller?: Pick<RunControllerOptions, 'concurrency' | 'checkpointPath' | 'idlePollMs'>;
  /** Persist the session state machine here (restart recovery). */
  statePath?: string | null;
  /** Persist the event stream JSONL here. */
  streamPath?: string | null;
  /** Consecutive task failures before the session auto-degrades. */
  failureStreakLimit?: number;
}

export interface SessionSnapshot {
  id: string;
  state: string;
  acceptsTasks: boolean;
  queue: Array<Pick<TrackedTask, 'taskId' | 'state' | 'error'>>;
  streamSeq: number;
  failureStreak: number;
}

/**
 * The session. Lifecycle: construct → start() → enqueue()/drain() →
 * pause()/resume() → shutdown(). Degradation is automatic after
 * `failureStreakLimit` consecutive failures; recovery is explicit.
 */
export class SessionRunner {
  readonly state: SessionStateMachine;
  readonly stream: SessionEventStream;
  private readonly controller: RunController;
  private readonly agent: RsiralsAgent;
  private readonly failureStreakLimit: number;
  private failureStreak = 0;
  private unsubState: (() => void) | null = null;

  constructor(opts: SessionRunnerOptions) {
    this.agent = opts.agent;
    this.failureStreakLimit = opts.failureStreakLimit ?? 3;
    this.state = new SessionStateMachine({ filePath: opts.statePath ?? null });
    this.stream = new SessionEventStream({ bus: opts.bus, filePath: opts.streamPath ?? null });
    this.controller = new RunController({
      execute: (task, signal) => this.agent.runTask(task, signal),
      concurrency: opts.controller?.concurrency ?? 1,
      checkpointPath: opts.controller?.checkpointPath ?? null,
      idlePollMs: opts.controller?.idlePollMs,
    });
    this.stream.attach(this.controller);
    // Failure-streak accounting rides on controller lifecycle events so any
    // executor (agent loop or injected stub) feeds the same auto-degrade path.
    this.controller.subscribe((e) => {
      if (e.kind === 'task.completed') {
        this.failureStreak = e.detail === 'failure' ? this.failureStreak + 1 : 0;
      } else if (e.kind === 'task.failed') {
        this.failureStreak++;
      }
      if (this.failureStreak >= this.failureStreakLimit && this.state.current === 'active') {
        void this.state.degrade(`failure streak ${this.failureStreak} ≥ limit ${this.failureStreakLimit}`).catch(() => undefined);
      }
    });
  }

  /** Start: restore prior state, open stores, go active (or degraded). */
  async start(signal?: AbortSignal): Promise<void> {
    // Restore BEFORE any transition: `starting` would be persisted and would
    // clobber the on-disk paused/degraded state we are about to read.
    const restored = await this.state.restore();
    if (!restored) {
      await this.state.transition('starting', 'session start');
    }
    await this.agent.start(signal);
    if (restored === 'degraded' || restored === 'paused') {
      // Resume in the persisted mode; the operator decides recovery. The
      // state machine already holds the restored state (restore() applied it
      // directly), so only the controller is re-synced here.
      if (restored === 'paused') this.controller.pause();
      return;
    }
    await this.state.transition('active', 'session active');
  }

  /** Enqueue a task (state machine gates intake; throws when not active). */
  enqueue(task: AgentTaskInput, options: { priority?: number } = {}): string {
    if (!this.state.acceptsTasks()) {
      throw new SessionStateError(this.state.current as never, 'active');
    }
    return this.controller.enqueue(task, options);
  }

  /** Drain the queue; degradation is event-driven (see constructor). */
  async drain(signal?: AbortSignal): Promise<{ completed: number; failed: number; cancelled: number }> {
    return this.controller.drain(signal);
  }

  pause(): void {
    if (this.state.current === 'active') {
      void this.state.transition('paused', 'operator pause').catch(() => undefined);
    }
    this.controller.pause();
  }

  async resume(reason = 'operator resume'): Promise<void> {
    if (this.state.current === 'paused') await this.state.transition('active', reason);
    else if (this.state.current === 'degraded') await this.state.recover(reason);
    else if (this.state.current === 'active') {
      /* already active */
    }
    this.controller.resume();
  }

  cancel(taskId: string, reason?: string): boolean {
    return this.controller.cancel(taskId, reason);
  }

  listTasks(): readonly TrackedTask[] {
    return this.controller.listTasks();
  }

  /** Subscribe to the merged stream (replays buffered records first). */
  subscribe(listener: (record: StreamRecord) => void, options: { since?: number } = {}): () => void {
    return this.stream.subscribe(listener, options);
  }

  /** IPC-safe snapshot (everything the renderer needs in one object). */
  snapshot(): SessionSnapshot {
    return {
      id: this.state.id,
      state: this.state.current,
      acceptsTasks: this.state.acceptsTasks(),
      queue: this.controller.listTasks().map((t) => ({ taskId: t.taskId, state: t.state, error: t.error })),
      streamSeq: this.stream.snapshot().seq,
      failureStreak: this.failureStreak,
    };
  }

  /** Shutdown: drain-nothing semantics — stop the controller, close the session. */
  async shutdown(reason = 'session shutdown'): Promise<void> {
    await this.controller.stop();
    await this.agent.shutdown();
    await this.state.shutdown(reason);
    this.unsubState?.();
    this.unsubState = null;
    await this.stream.close();
  }

  /** Restore queued tasks from the controller's checkpoint file. */
  async resumeFromCheckpoint(): Promise<number> {
    return this.controller.resumeFromCheckpoint();
  }
}
