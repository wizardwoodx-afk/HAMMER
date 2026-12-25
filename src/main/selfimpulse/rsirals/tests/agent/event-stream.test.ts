/**
 * SessionEventStream spec: bus + queue merge, seq monotonicity, since-replay,
 * waitFor, JSONL persistence + crash recovery and IPC-safe snapshots.
 */
import { describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { EventBus } from '../../src/core/eventbus/bus.js';
import { RunController } from '../../src/agent/run/run-controller.js';
import { SessionEventStream, isAgentEvent } from '../../src/agent/run/event-stream.js';
import type { AgentTaskInput, AgentTaskResult } from '../../src/agent/index.js';

function okResult(task: AgentTaskInput): AgentTaskResult {
  return {
    taskId: task.taskId ?? 'unknown', traceId: 't', episodeId: 'ep-x', answer: 'ok',
    outcome: 'success', toolCalls: [], skillsUsed: [],
    l1: { reflectionId: null, verdict: null, lessons: 0, skillsCreated: 0, skillsUpdated: 0 },
    durationMs: 1, tokensIn: 1, tokensOut: 1,
  };
}

describe('SessionEventStream', () => {
  it('merges bus + queue events with monotonic seqs and snapshot()', async () => {
    const bus = new EventBus({ validate: false });
    const stream = new SessionEventStream({ bus, pattern: 'agent.**' });
    const controller = new RunController({ execute: async (t) => okResult(t) });
    stream.attach(controller);
    controller.enqueue({ taskType: 'spec', input: 'a' });
    bus.publish('agent.task.started', { taskId: 'b', traceId: 'tr', taskType: 'spec' });
    await controller.drain();
    const records = stream.records();
    expect(records.some((r) => r.source === 'queue' && r.topic === 'task.completed')).toBe(true);
    expect(records.some((r) => r.source === 'bus' && r.topic === 'agent.task.started')).toBe(true);
    expect(records.map((r) => r.seq)).toEqual([...records.keys()].map((i) => i + 1));
    const snap = stream.snapshot();
    expect(() => JSON.stringify(snap)).not.toThrow();
    await stream.close();
  });

  it('subscribe(since) replays only newer records and stays live', async () => {
    const stream = new SessionEventStream({});
    stream.subscribe(() => undefined); // nothing
    const bus = new EventBus({ validate: false });
    // Reuse the stream's public push path via its bus-less constructor: publish via a temp bus is
    // not possible here, so exercise through a fresh stream with bus.
    const stream2 = new SessionEventStream({ bus, pattern: 'agent.**' });
    bus.publish('agent.skills.retrieved', { taskId: 't1', skillIds: [] });
    const seen: string[] = [];
    const off = stream2.subscribe((r) => seen.push(r.topic), { since: 1 });
    bus.publish('agent.task.failed', { taskId: 't2', error: 'x' });
    expect(seen).toEqual(['agent.task.failed']);
    off();
    bus.publish('agent.task.failed', { taskId: 't3', error: 'y' });
    expect(seen).toEqual(['agent.task.failed']);
    await stream2.close();
  });

  it('waitFor resolves on a matching prefix and rejects on timeout', async () => {
    const bus = new EventBus({ validate: false });
    const stream = new SessionEventStream({ bus, pattern: 'agent.**' });
    const hit = stream.waitFor('agent.skills.', 1000);
    bus.publish('agent.skills.retrieved', { taskId: 'w', skillIds: ['s'] });
    await expect(hit).resolves.toMatchObject({ topic: 'agent.skills.retrieved' });
    await expect(stream.waitFor('agent.nothere.', 20)).rejects.toThrow(/timed out/);
    await stream.close();
  });

  it('persists JSONL and recovers buffer + seq after a restart', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rsirals-stream-'));
    const file = join(dir, 'stream.jsonl');
    const bus = new EventBus({ validate: false });
    const stream = new SessionEventStream({ bus, pattern: 'agent.**', filePath: file });
    bus.publish('agent.task.started', { taskId: 'p1', traceId: 'tr', taskType: 'spec' });
    bus.publish('agent.task.started', { taskId: 'p2', traceId: 'tr', taskType: 'spec' });
    await new Promise((r) => setTimeout(r, 20)); // flush appends
    const text = await readFile(file, 'utf8');
    expect(text.split('\n').filter((l) => l.trim())).toHaveLength(2);

    const stream2 = new SessionEventStream({ filePath: file });
    const loaded = await stream2.loadPersisted();
    expect(loaded).toBe(2);
    expect(stream2.records().map((r) => r.seq)).toEqual([1, 2]);
    await stream.close();
    await stream2.close();
  });

  it('isAgentEvent narrows typed bus payloads', async () => {
    const bus = new EventBus({ validate: false });
    const stream = new SessionEventStream({ bus, pattern: 'agent.**' });
    bus.publish('agent.task.completed', {
      taskId: 'n', traceId: 't', episodeId: 'ep-1', answer: 'a', outcome: 'success',
      toolCalls: [], skillsUsed: [], l1: { reflectionId: null, verdict: null, lessons: 0, skillsCreated: 0, skillsUpdated: 0 },
      durationMs: 1, tokensIn: 1, tokensOut: 1,
    });
    const record = stream.records()[0]!;
    expect(isAgentEvent(record, 'agent.task.completed')).toBe(true);
    if (isAgentEvent(record, 'agent.task.completed')) {
      expect(record.payload.outcome).toBe('success');
    }
    expect(isAgentEvent(record, 'agent.tool.denied')).toBe(false);
    await stream.close();
  });
});
