/**
 * SessionRunner spec: agent + queue + state machine + event stream composed;
 * intake gating, auto-degradation on failure streaks, pause/resume, snapshots
 * and state persistence across restarts.
 */
import { describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { makeAgentWorld } from './helpers.js';
import { SessionRunner } from '../../src/agent/run/session-runner.js';

describe('SessionRunner', () => {
  it('runs queued tasks through the agent and emits stream records', async () => {
    const { agent, bus } = await makeAgentWorld({
      scripts: [{ match: 'hello', text: 'hello answer' }],
    });
    const session = new SessionRunner({ agent, bus, failureStreakLimit: 5 });
    await session.start();
    const id = session.enqueue({ taskType: 'spec', input: 'hello task', taskId: 't1' });
    expect(id).toBe('t1');
    const totals = await session.drain();
    expect(totals.completed).toBe(1);
    const snap = session.snapshot();
    expect(snap.state).toBe('active');
    expect(snap.streamSeq).toBeGreaterThan(0);
    expect(session.stream.records().some((r) => r.source === 'bus' && r.topic === 'agent.task.completed')).toBe(true);
    await session.shutdown();
  });

  it('gates task intake outside active state (fail-closed)', async () => {
    const { agent } = await makeAgentWorld();
    const session = new SessionRunner({ agent });
    expect(() => session.enqueue({ taskType: 'spec', input: 'x' })).toThrow(/illegal session transition/);
    await session.start();
    session.pause();
    expect(session.snapshot().acceptsTasks).toBe(false);
    expect(() => session.enqueue({ taskType: 'spec', input: 'x' })).toThrow(/illegal session transition/);
    await session.resume();
    expect(session.snapshot().acceptsTasks).toBe(true);
    await session.shutdown();
  });

  it('degrades automatically after a failure streak and recovers explicitly', async () => {
    const { agent } = await makeAgentWorld();
    const session = new SessionRunner({ agent, failureStreakLimit: 2 });
    await session.start();
    // Two failed episodes (bad transform op) cross the limit.
    session.enqueue({ taskType: 'spec', input: 'fail demo: bad args 1' });
    session.enqueue({ taskType: 'spec', input: 'fail demo: bad args 2' });
    await session.drain();
    expect(session.snapshot().state).toBe('degraded');
    expect(session.snapshot().failureStreak).toBe(2);
    await session.resume('fixed');
    expect(session.snapshot().state).toBe('active');
    await session.shutdown();
  });

  it('persists state and restores degraded mode after restart', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rsirals-session-runner-'));
    const statePath = join(dir, 'state.json');
    const { agent } = await makeAgentWorld();
    const session = new SessionRunner({ agent, statePath });
    await session.start();
    session.pause();
    await new Promise((r) => setTimeout(r, 10));
    expect((JSON.parse(await readFile(statePath, 'utf8')) as { state: string }).state).toBe('paused');

    // Fresh runner restores into paused mode (no shutdown in between so the
    // persisted state stays 'paused').
    const { agent: agent2 } = await makeAgentWorld();
    const session2 = new SessionRunner({ agent: agent2, statePath });
    await session2.start();
    expect(session2.snapshot().state).toBe('paused');
    expect(session2.snapshot().acceptsTasks).toBe(false);
    await session2.shutdown();
  });

  it('shutdown closes the stream (no further records accepted)', async () => {
    const { agent } = await makeAgentWorld();
    const session = new SessionRunner({ agent });
    await session.start();
    await session.shutdown();
    const before = session.stream.records().length;
    await session.shutdown('again');
    expect(session.stream.records().length).toBe(before);
    expect(() => session.enqueue({ taskType: 'spec', input: 'x' })).toThrow(/illegal session transition/);
  });
});
