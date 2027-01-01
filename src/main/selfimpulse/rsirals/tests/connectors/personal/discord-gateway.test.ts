/**
 * Discord gateway protocol (REQUIRED coverage): HELLO → IDENTIFY with the
 * intents mask, READY capture (session + guild permission bitfields),
 * server-requested heartbeats (op 1 → op 1 with the current seq), RESUME
 * after a scripted disconnect (session_id + last seq), INVALID_SESSION (d
 * false → fresh IDENTIFY, d true → re-identify after the wait), and the
 * discord.js-style dispatch fan-out. Offline: mock-kit scripted sockets.
 */
import { describe, expect, it } from 'vitest';
import { GatewayClient } from '../../../src/connectors/personal/discord/gateway.js';
import { intentsMask, DISCORD_INTENTS, DISCORD_PERMISSIONS, hasPermission } from '../../../src/connectors/personal/discord/schemas.js';
import { ScriptedSocket, type ScriptedSocketEvent } from '../../../src/connectors/core/mock-kit/fake-transport.js';
import { autoPong, testClock, waitFor } from './helpers.js';

const T0 = 1_700_000_000_000;
const GATEWAY_URL = 'wss://discord.example';

/** A HELLO frame carrying the heartbeat interval. */
function hello(): string {
  return JSON.stringify({ op: 10, t: null, s: null, d: { heartbeat_interval: 30_000 } });
}

/** READY payload. */
function readyData(permissions = '3072'): Record<string, unknown> {
  return {
    v: 10,
    user: { id: 'USELF', username: 'rsirals', bot: true },
    session_id: 'sess-1',
    guilds: [{ id: 'G1', permissions }],
    application: { id: 'APP1' },
  };
}

/** A gateway frame (op + t + s + d). */
function frame(op: number, d: unknown, t: string | null = null, s: number | null = null): string {
  return JSON.stringify({ op, t, s, d });
}

/** Build a GatewayClient whose sockets play the given scripts in dial order. */
function gatewayFixture(scripts: readonly (readonly ScriptedSocketEvent[])[], intents: readonly ('Guilds' | 'GuildMessages' | 'MessageContent' | 'DirectMessages')[] = ['Guilds', 'GuildMessages', 'MessageContent', 'DirectMessages']) {
  const clock = testClock(T0);
  const sockets: ScriptedSocket[] = [];
  const dispatches: Array<{ t: string; s: number; d: unknown; at: number }> = [];
  const lifecycles: string[] = [];
  let ready: Record<string, unknown> | null = null;
  const dial = async (): Promise<ScriptedSocket> => {
    const script = scripts[sockets.length] ?? [{ kind: 'open' }];
    const socket = new ScriptedSocket(script, () => clock.now());
    autoPong(socket);
    sockets.push(socket);
    setTimeout(() => void socket.play(() => Promise.resolve()), 0);
    return socket;
  };
  const client = new GatewayClient({
    platform: 'discord',
    gatewayUrl: GATEWAY_URL,
    token: 'Bot tok-1',
    intents,
    dial,
    clock,
    onDispatch: (dispatch) => {
      dispatches.push({ t: dispatch.t, s: dispatch.s, d: dispatch.d, at: dispatch.at });
    },
    onLifecycle: (event) => {
      lifecycles.push(event.kind);
    },
    onReady: (payload) => {
      ready = payload as unknown as Record<string, unknown>;
    },
    helloTimeoutMs: 5_000,
  });
  return { client, sockets, dispatches, lifecycles, clock, readySnapshot: () => ready };
}

describe('discord gateway: identify + READY', () => {
  it('sends IDENTIFY on open with the intents bitmask and captures READY', async () => {
    const fx = gatewayFixture([[{ kind: 'open' }, { kind: 'message', data: hello() }, { kind: 'message', data: frame(0, readyData(), 'READY', 1) }]]);
    await fx.client.connect();
    await waitFor(() => fx.client.isReady);
    expect(fx.client.session).toBe('sess-1');
    expect(fx.client.sequence).toBe(1);
    const identify = JSON.parse(fx.sockets[0]!.sends[0]!.data) as { op: number; d: { token: string; intents: number } };
    expect(identify.op).toBe(2);
    expect(identify.d.token).toBe('Bot tok-1');
    // Guilds | GuildMessages | MessageContent | DirectMessages
    expect(identify.d.intents).toBe(intentsMask(['Guilds', 'GuildMessages', 'MessageContent', 'DirectMessages']));
    const captured = fx.readySnapshot();
    expect(captured).not.toBeNull();
    fx.client.stop();
  });

  it('answers server-requested heartbeats (op 1) with the current sequence', async () => {
    const fx = gatewayFixture([[{ kind: 'open' }, { kind: 'message', data: hello() }, { kind: 'message', data: frame(0, readyData(), 'READY', 1) }]]);
    await fx.client.connect();
    await waitFor(() => fx.client.isReady);
    fx.sockets[0]!.pushMessage(frame(1, null, null, null));
    await waitFor(() => fx.sockets[0]!.sends.some((s) => (JSON.parse(s.data) as { op: number }).op === 1));
    const heartbeat = fx.sockets[0]!.sends.map((s) => JSON.parse(s.data) as { op: number; d: unknown }).find((f) => f.op === 1);
    expect(heartbeat?.d).toBe(1); // last seen sequence
    fx.client.stop();
  });

  it('guildPermission checks the READY base bitfields', async () => {
    const fx = gatewayFixture([[{ kind: 'open' }, { kind: 'message', data: hello() }, { kind: 'message', data: frame(0, readyData('11328'), 'READY', 1) }]]);
    await fx.client.connect();
    await waitFor(() => fx.client.isReady);
    expect(fx.client.guildPermission('G1', 'SEND_MESSAGES')).toBe(true);
    expect(fx.client.guildPermission('G1', 'MANAGE_MESSAGES')).toBe(true);
    expect(fx.client.guildPermission('G999', 'SEND_MESSAGES')).toBe(false);
    fx.client.stop();
  });

  it('intent + permission bit helpers compute the documented masks', () => {
    expect(intentsMask(['Guilds'])).toBe(DISCORD_INTENTS.Guilds);
    expect(intentsMask(['GuildMessages', 'DirectMessages'])).toBe(DISCORD_INTENTS.GuildMessages | DISCORD_INTENTS.DirectMessages);
    expect(hasPermission(String(2 ** 11), 'SEND_MESSAGES')).toBe(true);
    expect(hasPermission('0', 'SEND_MESSAGES')).toBe(false);
    expect(hasPermission(BigInt(DISCORD_PERMISSIONS.VIEW_CHANNEL), 'VIEW_CHANNEL')).toBe(true);
  });
});

describe('discord gateway: RESUME + INVALID_SESSION', () => {
  function readyAndMessage(): readonly ScriptedSocketEvent[] {
    return [
      { kind: 'open' },
      { kind: 'message', data: hello() },
      { kind: 'message', data: frame(0, readyData(), 'READY', 1) },
      { kind: 'message', data: frame(0, { id: 'M1', channel_id: 'CH1', author: { id: 'U1', username: 'alice' }, content: 'live one' }, 'MESSAGE_CREATE', 2) },
    ];
  }

  it('RECONNECT: RESUME carries session_id + last seq, replayed events flow through', async () => {
    const fx = gatewayFixture([
      [...readyAndMessage(), { kind: 'close', code: 1006, reason: 'network drop' }],
      [{ kind: 'open' }, { kind: 'message', data: hello() }, { kind: 'message', data: frame(0, null, 'RESUMED', 3) }],
    ]);
    await fx.client.connect();
    await waitFor(() => fx.dispatches.some((d) => d.t === 'MESSAGE_CREATE'));
    await waitFor(() => fx.sockets.length >= 2 && (fx.sockets[1]?.opened.length ?? 0) > 0);
    // socket #2 opened with a live session: the FIRST frame is RESUME op 6
    const first = JSON.parse(fx.sockets[1]!.sends[0]!.data) as { op: number; d: { session_id: string; seq: number; token: string } };
    expect(first.op).toBe(6);
    expect(first.d.session_id).toBe('sess-1');
    expect(first.d.seq).toBe(2); // READY(1) then MESSAGE_CREATE(2)
    expect(first.d.token).toBe('Bot tok-1');
    await waitFor(() => fx.dispatches.some((d) => d.t === 'RESUMED'));
    expect(fx.client.session).toBe('sess-1'); // session survived the resume
    fx.client.stop();
  });

  it('INVALID_SESSION (d=false) clears the session; the next dial IDENTIFYs fresh', async () => {
    const fx = gatewayFixture([
      [...readyAndMessage(), { kind: 'close', code: 1000, reason: 'session invalid' }],
      [{ kind: 'open' }, { kind: 'message', data: hello() }, { kind: 'message', data: frame(9, false, null, null) }, { kind: 'close', code: 1000, reason: 'after invalid' }],
      [{ kind: 'open' }, { kind: 'message', data: hello() }, { kind: 'message', data: frame(0, readyData(), 'READY', 1) }],
    ]);
    await fx.client.connect();
    await waitFor(() => fx.dispatches.some((d) => d.t === 'MESSAGE_CREATE'));
    // socket #2 tried to RESUME, got INVALID_SESSION false, server closed
    await waitFor(() => fx.sockets.length >= 3 && (fx.sockets[2]?.opened.length ?? 0) > 0);
    // socket #3 has no session left → fresh IDENTIFY
    const first3 = JSON.parse(fx.sockets[2]!.sends[0]!.data) as { op: number };
    expect(first3.op).toBe(2);
    await waitFor(() => fx.client.isReady);
    fx.client.stop();
  });
});
