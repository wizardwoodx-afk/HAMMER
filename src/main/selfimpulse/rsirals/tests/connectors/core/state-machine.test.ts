/** Connection state machine: legal transitions, guard errors, snapshot fields. */
import { describe, expect, it } from 'vitest';
import { CONNECTION_TRANSITIONS, ConnectionStateMachine } from '../../../src/connectors/core/connection/state-machine.js';
import { ConnectorStateError } from '../../../src/connectors/core/errors/index.js';

function machine(): ConnectionStateMachine {
  let t = 1_000;
  return new ConnectionStateMachine({ platform: 'slack', clock: () => (t += 100) });
}

describe('CONNECTION_TRANSITIONS table', () => {
  it('allows the canonical lifecycle disconnected→connecting→connected→degraded→backoff→connecting', () => {
    expect(CONNECTION_TRANSITIONS['disconnected']).toEqual(['connecting']);
    expect(CONNECTION_TRANSITIONS['connecting']).toContain('connected');
    expect(CONNECTION_TRANSITIONS['connected']).toContain('degraded');
    expect(CONNECTION_TRANSITIONS['degraded']).toContain('backoff');
    expect(CONNECTION_TRANSITIONS['backoff']).toEqual(['connecting', 'disconnected']);
  });

  it('allows teardown from every live state', () => {
    for (const state of ['connecting', 'connected', 'degraded', 'backoff'] as const) {
      expect(CONNECTION_TRANSITIONS[state]).toContain('disconnected');
    }
  });
});

describe('ConnectionStateMachine', () => {
  it('starts disconnected and inactive', () => {
    const m = machine();
    expect(m.current).toBe('disconnected');
    expect(m.isActive).toBe(false);
  });

  it('walks the full lifecycle and reports events', () => {
    const events: Array<{ from: string; to: string; reason: string }> = [];
    const observed = new ConnectionStateMachine({
      platform: 'slack',
      clock: () => 1,
      onTransition: (e) => events.push({ from: e.from, to: e.to, reason: e.reason ?? '' }),
    });
    expect(observed.beginConnect().to).toBe('connecting');
    expect(observed.markConnected().to).toBe('connected');
    expect(observed.isActive).toBe(true);
    expect(observed.markDegraded('websocket flapping').to).toBe('degraded');
    expect(observed.isActive).toBe(true);
    expect(observed.markBackoff('stale').to).toBe('backoff');
    expect(observed.isActive).toBe(false);
    expect(observed.beginConnect().to).toBe('connecting');
    expect(observed.markConnected().to).toBe('connected');
    expect(observed.disconnect().to).toBe('disconnected');
    expect(events.map((e) => `${e.from}→${e.to}`)).toEqual([
      'disconnected→connecting',
      'connecting→connected',
      'connected→degraded',
      'degraded→backoff',
      'backoff→connecting',
      'connecting→connected',
      'connected→disconnected',
    ]);
  });

  it('counts connect attempts and resets on success', () => {
    const m = machine();
    m.beginConnect();
    m.markBackoff('boom');
    m.beginConnect();
    m.markBackoff('boom again');
    expect(m.snapshot().attempts).toBe(2);
    m.beginConnect();
    m.markConnected();
    expect(m.snapshot().attempts).toBe(0);
  });

  it('tracks degraded reasons until reconnected', () => {
    const m = machine();
    m.beginConnect();
    m.markConnected();
    m.markDegraded('rtt high');
    m.markDegraded('dropped frames');
    expect(m.snapshot().degradedReasons).toEqual(['rtt high', 'dropped frames']);
    m.markBackoff('reset');
    m.beginConnect();
    m.markConnected();
    expect(m.snapshot().degradedReasons).toEqual([]);
  });

  it('throws ConnectorStateError on illegal transitions', () => {
    const m = machine();
    expect(() => m.markConnected()).toThrow(ConnectorStateError);
    try {
      m.beginConnect();
      m.markConnected();
      m.disconnect();
      m.markDegraded('too late');
      expect.unreachable('degraded after disconnect must throw');
    } catch (e) {
      expect(e).toBeInstanceOf(ConnectorStateError);
      expect((e as ConnectorStateError).from).toBe('disconnected');
      expect((e as ConnectorStateError).to).toBe('degraded');
    }
  });

  it('routes invalid transitions to onInvalidTransition instead of throwing', () => {
    const invalid: Array<[string, string]> = [];
    const m = new ConnectionStateMachine({
      platform: 'slack',
      clock: () => 1,
      onInvalidTransition: (from, to) => invalid.push([from, to]),
    });
    const event = m.markConnected(); // illegal from disconnected
    expect(event.to).toBe('disconnected'); // no-op event
    expect(m.current).toBe('disconnected');
    expect(invalid).toEqual([['disconnected', 'connected']]);
  });

  it('requireState guards API calls', () => {
    const m = machine();
    expect(() => m.requireState('connected')).toThrow(/requires connection state/);
    m.beginConnect();
    m.markConnected();
    expect(() => m.requireState('connected', 'degraded')).not.toThrow();
  });

  it('stableFor measures connection uptime', () => {
    let t = 1_000;
    const m = new ConnectionStateMachine({ platform: 'x', clock: () => t });
    expect(m.stableFor(100)).toBe(false);
    m.beginConnect();
    m.markConnected();
    t += 500;
    expect(m.stableFor(100)).toBe(true);
    expect(m.stableFor(600)).toBe(false);
  });

  it('snapshot exposes connectedForMs, timestamps and lastError', () => {
    let t = 5_000;
    const m = new ConnectionStateMachine({ platform: 'x', clock: () => t });
    m.beginConnect();
    m.markConnected();
    t += 250;
    const snap = m.snapshot();
    expect(snap.state).toBe('connected');
    expect(snap.connectedForMs).toBe(250);
    expect(snap.lastConnectedAt).toBeGreaterThan(0);
    m.markBackoff('ECONNRESET');
    const snap2 = m.snapshot();
    expect(snap2.lastError).toBe('ECONNRESET');
    expect(snap2.connectedForMs).toBeNull();
    m.disconnect();
    expect(m.snapshot().lastDisconnectedAt).not.toBeNull();
  });

  it('reset silently returns to disconnected', () => {
    const m = machine();
    m.beginConnect();
    m.markConnected();
    m.reset();
    expect(m.current).toBe('disconnected');
    expect(m.snapshot().attempts).toBe(0);
  });
});
