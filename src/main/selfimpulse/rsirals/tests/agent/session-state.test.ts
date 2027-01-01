/**
 * SessionStateMachine spec: transition table enforcement, history, listeners,
 * persistence + restore and shutdown idempotence.
 */
import { describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { SessionStateMachine, SessionStateError } from '../../src/agent/run/session-state.js';

describe('SessionStateMachine', () => {
  it('follows the happy path created → starting → active → draining → closed', async () => {
    const m = new SessionStateMachine({ sessionId: 's1' });
    await m.transition('starting', 'boot');
    await m.transition('active', 'stores open');
    expect(m.acceptsTasks()).toBe(true);
    await m.shutdown('done');
    expect(m.current).toBe('closed');
    expect(m.transitions.map((t) => t.to)).toEqual(['starting', 'active', 'draining', 'closed']);
    expect(m.transitions[0]).toMatchObject({ from: 'created', to: 'starting', reason: 'boot' });
  });

  it('rejects illegal transitions with a typed error (fail-closed)', async () => {
    const m = new SessionStateMachine();
    await expect(m.transition('draining', 'skip')).rejects.toBeInstanceOf(SessionStateError);
    await expect(m.transition('active', 'jump')).rejects.toThrow(/illegal session transition/);
    await m.transition('starting', 'boot');
    // draining is not reachable from starting (must go active first)
    await expect(m.transition('draining', 'rewind')).rejects.toBeInstanceOf(SessionStateError);
  });

  it('degrade/recover and pause semantics', async () => {
    const m = new SessionStateMachine();
    await m.transition('starting', 'boot');
    await m.transition('active', 'ready');
    await m.degrade('audit chain broken');
    expect(m.current).toBe('degraded');
    expect(m.acceptsTasks()).toBe(false);
    await m.recover('chain re-verified');
    expect(m.current).toBe('active');
    await m.transition('paused', 'operator pause');
    expect(m.acceptsTasks()).toBe(false);
    await m.transition('active', 'resume');
  });

  it('notifies listeners and stays resilient to listener errors', async () => {
    const m = new SessionStateMachine();
    const seen: string[] = [];
    m.subscribe((t) => seen.push(t.to));
    m.subscribe(() => { throw new Error('listener boom'); });
    await m.transition('starting', 'boot');
    expect(seen).toEqual(['starting']);
  });

  it('persists state and restores it (restart recovery)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rsirals-session-'));
    const file = join(dir, 'session.json');
    const m = new SessionStateMachine({ filePath: file, sessionId: 'persist-me' });
    await m.transition('starting', 'boot');
    await m.transition('active', 'ready');
    const saved = JSON.parse(await readFile(file, 'utf8')) as { state: string; sessionId: string };
    expect(saved.state).toBe('active');
    expect(saved.sessionId).toBe('persist-me');

    const m2 = new SessionStateMachine({ filePath: file });
    const restored = await m2.restore();
    expect(restored).toBe('active');
    expect(m2.current).toBe('active');
    expect(m2.id).toBe('persist-me');
    expect(m2.transitions.length).toBeGreaterThan(0);
  });

  it('shutdown is idempotent and closed sessions accept nothing', async () => {
    const m = new SessionStateMachine();
    await m.transition('starting', 'boot');
    await m.shutdown();
    await m.shutdown('again');
    expect(m.current).toBe('closed');
    expect(m.canTransition('active')).toBe(false);
  });
});
