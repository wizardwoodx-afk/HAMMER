/**
 * Slack Socket Mode protocol + transport resilience (REQUIRED coverage):
 * hello handshake, envelope acknowledgements, server ping → pong, replay
 * dedup through the resume tracker, RECONNECT after a scripted disconnect
 * with cursor/event-id resume (replayed events are skipped exactly once),
 * hello-timeout and transport-error surfacing. Uses the mock-kit scripted
 * websocket + a scripted PlatformClient — fully offline.
 */
import { describe, expect, it } from 'vitest';
import { SlackConnector } from '../../../src/connectors/personal/slack/connector.js';
import { SocketModeClient, msToTs } from '../../../src/connectors/personal/slack/socket-mode.js';
import { ConnectorTransportError } from '../../../src/connectors/core/errors/index.js';
import { ResumeTracker, MemoryCursorStore } from '../../../src/connectors/core/connection/cursor.js';
import { ScriptedSocket, type ScriptedSocketEvent } from '../../../src/connectors/core/mock-kit/fake-transport.js';
import { autoPong, connectorHarness, flush, slackEventsApiFrame, testClock, waitFor, FakePlatformClient, type ConnectorHarness } from './helpers.js';

const HELLO = JSON.stringify({ type: 'hello' });

/** One Events API callback (message text). */
function messageCallback(eventId: string, text: string, ts: string): Record<string, unknown> {
  return {
    team_id: 'T1',
    event: {
      type: 'message', channel: 'C1', channel_type: 'channel', user: 'U9', bot_id: null,
      text, ts, thread_ts: null, subtype: null, hidden: false, files: [], file: null,
      message: null, deleted_ts: null, parent_user_id: null, edited: null, attachments: [],
    },
    event_id: eventId,
    event_time: 1_700_000_000_000,
  };
}

/** Fixture result: the connector + its scripted sockets. */
interface SocketFixture extends ConnectorHarness {
  connector: SlackConnector;
  sockets: ScriptedSocket[];
}

/** Build a SlackConnector whose sockets play the given scripts in dial order. */
function fixture(scripts: readonly (readonly ScriptedSocketEvent[])[], http?: FakePlatformClient): SocketFixture {
  const client = http ?? new FakePlatformClient();
  client.stub('POST', '/auth.test', { ok: true, user_id: 'UBOT', user: 'rsirals', team: 'T1', team_id: 'T1', bot_id: 'B1', url: null });
  client.stub('POST', '/apps.connections.open', { ok: true, url: 'wss://slack.example/mode' });
  const base = connectorHarness('slack', { appToken: 'xapp-test', botToken: 'xoxb-test' }, { http: client });
  const sockets: ScriptedSocket[] = [];
  const dial = async (url: string): Promise<ScriptedSocket> => {
    const script = sockets.length === 0 ? scripts[0] : scripts[sockets.length] ?? [{ kind: 'open' }];
    const socket = new ScriptedSocket(script, () => base.clock.now());
    autoPong(socket);
    void url;
    autoPong(socket); // dial target comes from apps.connections.open
    sockets.push(socket);
    autoPong(socket);
    setTimeout(() => void socket.play(() => Promise.resolve()), 0);
    return socket;
  };
  const connector = new SlackConnector({ ...base.ctx, config: { ...base.ctx.config, transports: { http: client, clock: base.clock, dial } } });
  return { ...base, connector, sockets, http: client };
}

/** Schedule the socket script to auto-play one macrotask later (after handlers register). */
function autoPlay(socket: ScriptedSocket): void {
  setTimeout(() => void socket.play(() => Promise.resolve()), 0);
}

describe('Socket Mode protocol (SocketModeClient direct)', () => {
  it('acks envelopes by echoing envelope_id and skips malformed payloads', async () => {
    const clock = testClock();
    let acked = 0;
    const tracker = new ResumeTracker('slack', new MemoryCursorStore(), 'socket-mode');
    const socket = new ScriptedSocket([{ kind: 'open' }, { kind: 'message', data: HELLO }], () => clock.now());
    autoPlay(socket);
    const client = new SocketModeClient({
      platform: 'slack',
      openConnection: () => Promise.resolve('wss://slack/fake'),
      dial: () => Promise.resolve(socket),
      clock,
      resumeTracker: tracker,
      helloTimeoutMs: null,
      onEvent: () => {
        acked++;
      },
    });
    await client.connect();
    socket.pushMessage(slackEventsApiFrame('Env-A', messageCallback('EvA', 'hello', '1700000000.000001')));
    socket.pushMessage(slackEventsApiFrame('Env-B', messageCallback('EvB', 'again', '1700000000.000002')));
    socket.pushMessage(JSON.stringify({ type: 'events_api', envelope_id: null, payload: {} }));
    await flush(2);
    expect(acked).toBe(2);
    const acks = socket.sends.map((s) => JSON.parse(s.data) as { envelope_id?: string }).map((s) => s.envelope_id);
    expect(acks).toContain('Env-A');
    expect(acks).toContain('Env-B');
    client.stop();
  });

  it('answers server pings with pongs carrying the envelope id', async () => {
    const clock = testClock();
    const socket = new ScriptedSocket([{ kind: 'open' }, { kind: 'message', data: HELLO }], () => clock.now());
    autoPlay(socket);
    const client = new SocketModeClient({
      platform: 'slack',
      openConnection: () => Promise.resolve('wss://slack/fake'),
      dial: () => Promise.resolve(socket),
      clock,
      resumeTracker: new ResumeTracker('slack', new MemoryCursorStore(), 'socket-mode'),
      helloTimeoutMs: null,
      onEvent: () => undefined,
    });
    await client.connect();
    socket.pushMessage(JSON.stringify({ type: 'ping', envelope_id: 'ping-9' }));
    await flush(2);
    const pong = socket.sends.map((s) => JSON.parse(s.data) as Record<string, unknown>).find((f) => f['type'] === 'pong');
    expect(pong).toMatchObject({ type: 'pong', envelope_id: 'ping-9' });
    client.stop();
  });

  it('hello timeout rejects the connect promise with a typed transport error', async () => {
    const clock = testClock();
    const socket = new ScriptedSocket([{ kind: 'open' }], () => clock.now());
    autoPlay(socket);
    const client = new SocketModeClient({
      platform: 'slack',
      openConnection: () => Promise.resolve('wss://slack/fake'),
      dial: () => Promise.resolve(socket),
      clock,
      resumeTracker: new ResumeTracker('slack', new MemoryCursorStore(), 'socket-mode'),
      helloTimeoutMs: 5,
      onEvent: () => undefined,
    });
    await expect(client.connect()).rejects.toThrow(/hello timeout/);
    client.stop();
  });

  it('msToTs emits Slack ts precision for cursor math', () => {
    expect(msToTs(1_700_000_000_123)).toBe('1700000000.123');
  });
});

describe('Socket Mode through the connector: reconnect + replay dedup', () => {
  it('RECONNECT after a scripted disconnect: replays are skipped, new events flow, cursor advances', async () => {
    const script1: readonly ScriptedSocketEvent[] = [
      { kind: 'open' },
      { kind: 'message', data: HELLO },
      { kind: 'message', data: slackEventsApiFrame('Env-1', messageCallback('Ev1', 'first event', '1700000000.000100')) },
      { kind: 'close', code: 1006, reason: 'network drop' },
    ];
    const script2: readonly ScriptedSocketEvent[] = [
      { kind: 'open' },
      { kind: 'message', data: HELLO },
    ];
    const fx = fixture([script1, script2]);
    await fx.connector.connect();
    // the scripted drop triggers the backoff redial; wait until socket #2
    // is actually OPEN (its play timer fired) before replaying events
    await flush(6);
    await waitFor(() => fx.sockets.length >= 2 && (fx.sockets[1]?.opened.length ?? 0) > 0);
    expect(fx.sockets.length).toBe(2);
    // first socket acked envelope Env-1 before the drop
    const acks1 = fx.sockets[0]!.sends.map((s) => JSON.parse(s.data) as Record<string, unknown>);
    expect(acks1.some((f) => f['envelope_id'] === 'Env-1')).toBe(true);
    // replay the SAME event id after resume + one new event
    fx.sockets[1]!.pushMessage(slackEventsApiFrame('Env-1r', messageCallback('Ev1', 'first event', '1700000000.000100')));
    fx.sockets[1]!.pushMessage(slackEventsApiFrame('Env-2', messageCallback('Ev2', 'second event', '1700000000.000200')));
    await flush(6);
    const received = fx.events.filter((e) => e.type === 'message.received');
    // first event (pre-drop) + second event (post-resume); the REPLAY of Ev1
    // was skipped by the event-id dedup — 'first event' appears exactly once
    expect(received).toHaveLength(2);
    const texts = received.map((e) => (e.type === 'message.received' ? e.message.text : ''));
    expect(texts.filter((t) => t === 'first event')).toHaveLength(1);
    expect(texts).toContain('second event');
    expect(fx.connector.lastProcessedEventId).toBe('Ev2');
    // connection came back healthy after the resume
    const health = await fx.connector.health();
    expect(['healthy', 'degraded']).toContain(health.status);
    await fx.connector.disconnect('done');
  });

  it('connection events track the disconnect + resume on the event bus topic', async () => {
    const script1: readonly ScriptedSocketEvent[] = [
      { kind: 'open' },
      { kind: 'message', data: HELLO },
      { kind: 'close', code: 1006, reason: 'network drop' },
    ];
    const fx = fixture([script1, [{ kind: 'open' }, { kind: 'message', data: HELLO }]]);
    await fx.connector.connect();
    await flush(20);
    const states = fx.events.filter((e) => e.type === 'connection.state');
    if (states.length === 0) throw new Error('connection events missing');
    const targets = states.map((e) => (e.type === 'connection.state' ? e.to : ''));
    expect(targets).toContain('connected');
    expect(targets).toContain('backoff'); // scripted close surfaced as reconnect-scheduled
    await fx.connector.disconnect();
  });

  it('a socket error before hello surfaces as a typed transport failure', async () => {
    const fx = fixture([[{ kind: 'error', message: 'dial refused' }]]);
    await expect(fx.connector.connect()).rejects.toThrow(ConnectorTransportError);
    await fx.connector.disconnect();
    expect(fx.connector.connectionState).toBe('disconnected');
  });
});
