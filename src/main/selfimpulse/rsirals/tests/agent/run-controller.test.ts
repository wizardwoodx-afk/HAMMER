/**
 * RunController spec: task queue, priority ordering, cancellation, pause/resume,
 * checkpoint persistence + restore, and event streaming.
 */
import { describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { RunController, type QueueSnapshot } from '../../src/agent/run/run-controller.js';
import type { AgentTaskInput, AgentTaskResult } from '../../src/agent/index.js';

function okResult(task: AgentTaskInput): AgentTaskResult {
  return {
    taskId: task.taskId ?? 'unknown',
    traceId: 't',
    episodeId: 'ep-x',
    answer: 'ok',
    outcome: 'success',
    toolCalls: [],
    skillsUsed: [],
    l1: { reflectionId: null, verdict: null, lessons: 0, skillsCreated: 0, skillsUpdated: 0 },
    durationMs: 1,
    tokensIn: 1,
    tokensOut: 1,
  };
}

function makeController(overrides: {
  execute?: (task: AgentTaskInput, signal: AbortSignal) => Promise<AgentTaskResult>;
  concurrency?: number;
  checkpointPath?: string | null;
} = {}) {
  return new RunController({
    execute: overrides.execute ?? (async (task) => okResult(task)),
    concurrency: overrides.concurrency ?? 1,
    checkpointPath: overrides.checkpointPath ?? null,
  });
}

describe('RunController', () => {
  it('drains a queue and reports per-task outcomes', async () => {
    const controller = makeController();
    const ids = ['a', 'b', 'c'].map((t) => controller.enqueue({ taskType: 'spec', input: t }));
    expect(ids).toHaveLength(3);
    const totals = await controller.drain();
    expect(totals).toEqual({ completed: 3, failed: 0, cancelled: 0 });
    expect(controller.listTasks().every((t) => t.state === 'completed')).toBe(true);
  });

  it('higher priority tasks run first', async () => {
    const order: string[] = [];
    const controller = makeController({
      execute: async (task) => {
        order.push(task.input);
        return okResult(task);
      },
    });
    controller.enqueue({ taskType: 'spec', input: 'low' }, { priority: 0 });
    controller.enqueue({ taskType: 'spec', input: 'high' }, { priority: 10 });
    controller.enqueue({ taskType: 'spec', input: 'mid' }, { priority: 5 });
    await controller.drain();
    expect(order).toEqual(['high', 'mid', 'low']);
  });

  it('fails a task when the executor throws and continues the queue', async () => {
    const controller = makeController({
      execute: async (task) => {
        if (task.input === 'boom') throw new Error('boom');
        return okResult(task);
      },
    });
    controller.enqueue({ taskType: 'spec', input: 'boom' });
    controller.enqueue({ taskType: 'spec', input: 'fine' });
    const totals = await controller.drain();
    expect(totals).toEqual({ completed: 1, failed: 1, cancelled: 0 });
    const boom = controller.listTasks().find((t) => t.task.input === 'boom');
    expect(boom?.state).toBe('failed');
    expect(boom?.error).toBe('boom');
  });

  it('cancels a queued task', async () => {
    const controller = makeController();
    const id = controller.enqueue({ taskType: 'spec', input: 'never' });
    expect(controller.cancel(id, 'test')).toBe(true);
    const totals = await controller.drain();
    expect(totals.cancelled).toBe(1);
    expect(totals.completed).toBe(0);
  });

  it('pause blocks new starts; resume drains the backlog', async () => {
    const controller = makeController();
    controller.enqueue({ taskType: 'spec', input: 'p1' });
    controller.pause();
    expect(controller.state).toBe('paused');
    const totals = await controller.drain();
    expect(totals.completed).toBe(0); // paused tasks never started
    controller.resume();
    const totals2 = await controller.drain();
    expect(totals2.completed).toBe(1);
  });

  it('persists a checkpoint snapshot and restores queued tasks from it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rsirals-runctl-'));
    const file = join(dir, 'checkpoint.json');
    const controller = makeController({ checkpointPath: file });
    controller.enqueue({ taskType: 'spec', input: 'one', taskId: 't-one' });
    await controller.persistSnapshot();
    const saved = JSON.parse(await readFile(file, 'utf8')) as QueueSnapshot;
    expect(saved.tasks).toHaveLength(1);
    expect(saved.tasks[0]!.taskId).toBe('t-one');

    // Fresh controller resumes from the snapshot.
    const controller2 = makeController({ checkpointPath: file });
    const restored = await controller2.resumeFromCheckpoint();
    expect(restored).toBe(1);
    const totals = await controller2.drain();
    expect(totals.completed).toBe(1);
    expect(controller2.listTasks()[0]!.taskId).toBe('t-one');
  });

  it('emits lifecycle events on the stream', async () => {
    const controller = makeController();
    const events: string[] = [];
    const unsubscribe = controller.subscribe((e) => events.push(e.kind));
    controller.enqueue({ taskType: 'spec', input: 'e' });
    await controller.drain();
    unsubscribe();
    expect(events).toContain('task.enqueued');
    expect(events).toContain('task.started');
    expect(events).toContain('task.completed');
  });

  it('stop() is idempotent and rejects further enqueues', async () => {
    const controller = makeController();
    await controller.stop();
    expect(() => controller.enqueue({ taskType: 'spec', input: 'x' })).toThrow(/stopped/);
    await expect(controller.drain()).rejects.toThrow(/stopped/);
  });
});
