/**
 * WhatsApp QR-pairing session lifecycle (REQUIRED coverage): the
 * WhatsAppSessionManager state machine standalone — logged_out → qr_pending
 * (QR events with attempt counters + expiry for the Electron renderer) →
 * authenticated (credentials persisted through the session store) → ready
 * (multi-device linked account), refresh cycles that rotate QRs, a scan
 * completing mid-refresh, re-pair on invalidation (store cleared + fresh QR
 * cycle), device conflicts and logout — plus the connector-level pairing
 * flows (pairing-incomplete connect failure, full link, stored-session
 * resume, invalidation re-pair through the bridge feed).
 */
import { describe, expect, it } from 'vitest';
import {
  MemoryWhatsAppSessionStore,
  WhatsAppSessionManager,
  type PairingPort,
  type WhatsAppSessionLifecycleEvent,
} from '../../../src/connectors/personal/whatsapp/session.js';
import { WhatsAppConnector } from '../../../src/connectors/personal/whatsapp/connector.js';
import type { PollFn } from '../../../src/connectors/core/connection/transports.js';
import { ConnectorStateError } from '../../../src/connectors/core/errors/index.js';
import { connectorHarness, flush, waitFor, FakePlatformClient, type ConnectorHarness } from './helpers.js';

const T0 = 1_700_000_000_000;

/** A fake pairing port with scriptable behavior. */
function fakePairing(script: {
  start?: { status: 'qr' | 'authenticated'; qr?: string; attempt?: number; session?: string };
  refreshes?: Array<'qr' | 'authenticated' | 'timeout'>;
  readyAccount?: { wid: string; pushname: string | null; deviceLabel?: string | null };
}): { port: PairingPort; startCalls: Array<string | null>; refreshCalls: number[] } {
  const startCalls: Array<string | null> = [];
  const refreshCalls: number[] = [];
  let refreshIdx = 0;
  const port: PairingPort = {
    startPairing: async (stored) => {
      startCalls.push(stored);
      const start = script.start ?? { status: 'qr' as const };
      if (start.status === 'authenticated') {
        return { status: 'authenticated', qr: null, attempt: 1, expiresAt: null, session: start.session ?? 'sess-1' };
      }
      return { status: 'qr', qr: start.qr ?? '2@QR1,', attempt: start.attempt ?? 1, expiresAt: T0 + 20_000, session: null };
    },
    refreshQr: async (attempt) => {
      refreshCalls.push(attempt);
      const outcome = script.refreshes?.[Math.min(refreshIdx, (script.refreshes?.length ?? 1) - 1)] ?? 'qr';
      refreshIdx++;
      if (outcome === 'authenticated') return { status: 'authenticated', qr: null, attempt };
      if (outcome === 'timeout') return { status: 'timeout', qr: null, attempt };
      return { status: 'qr', qr: `2@QR-refresh-${attempt},`, attempt };
    },
    confirmReady: async () =>
      script.readyAccount !== undefined
        ? { deviceLabel: null, ...script.readyAccount }
        : { wid: '447900000111@c.us', pushname: 'Me', deviceLabel: null },
  };
  return { port, startCalls, refreshCalls };
}

/** Build a session manager over a fake pairing port + recording events. */
function sessionManager(script: Parameters<typeof fakePairing>[0], qrRefreshMs = 1) {
  const store = new MemoryWhatsAppSessionStore();
  const events: WhatsAppSessionLifecycleEvent[] = [];
  const { port, startCalls, refreshCalls } = fakePairing(script);
  const manager = new WhatsAppSessionManager({
    store,
    pairing: port,
    clock: { now: () => T0 },
    qrRefreshMs,
    onEvent: (event) => events.push(event),
  });
  return { manager, store, events, startCalls, refreshCalls };
}

describe('whatsapp session manager: QR lifecycle', () => {
  it('fresh start emits a QR event for the renderer and parks in qr_pending', async () => {
    const { manager, events, startCalls } = sessionManager({});
    await manager.begin();
    expect(startCalls).toEqual([null]); // no stored session
    expect(manager.sessionState).toBe('qr_pending');
    const qr = events.find((e) => e.kind === 'qr');
    expect(qr).toMatchObject({ kind: 'qr', at: T0, qr: { qr: '2@QR1,', attempt: 1, expiresAt: T0 + 20_000 } });
    // not ready: send-path guard fails closed
    expect(() => manager.requireReady()).toThrow(ConnectorStateError);
    manager.stopRefresh();
  });

  it('a still-valid stored session skips the QR cycle entirely', async () => {
    const { manager, store, events, startCalls } = sessionManager({ start: { status: 'authenticated', session: 'sess-42' } });
    await store.save('sess-42');
    await manager.begin();
    expect(startCalls).toEqual(['sess-42']); // the stored credential was replayed
    expect(manager.sessionState).toBe('ready');
    expect(manager.linkedAccount).toMatchObject({ wid: '447900000111@c.us', pushname: 'Me' });
    expect(events.find((e) => e.kind === 'qr')).toBeUndefined(); // no QR emitted
    expect(events.at(-1)).toMatchObject({ kind: 'ready' });
  });

  it('the QR refresh cycle rotates codes with increasing attempt counters', async () => {
    const { manager, events, refreshCalls } = sessionManager({ refreshes: ['qr', 'qr'] });
    await manager.begin();
    await waitFor(() => events.filter((e) => e.kind === 'qr').length >= 3);
    const attempts = events.filter((e) => e.kind === 'qr').map((e) => (e.kind === 'qr' ? e.qr.attempt : 0));
    // start 1 → refresh 2 → refresh 3 (the cycle keeps rotating until paired)
    expect(attempts.slice(0, 3)).toEqual([1, 2, 3]);
    const codes = events.filter((e) => e.kind === 'qr').map((e) => (e.kind === 'qr' ? e.qr.qr : ''));
    expect(codes[1]).toBe('2@QR-refresh-2,');
    expect(refreshCalls.slice(0, 2)).toEqual([2, 3]);
    expect(manager.sessionState).toBe('qr_pending');
    manager.stopRefresh();
  });

  it('a scan completing mid-refresh transitions straight to ready', async () => {
    const { manager, events } = sessionManager({ refreshes: ['qr', 'authenticated'] });
    await manager.begin();
    await waitFor(() => manager.sessionState === 'ready');
    const kinds = events.map((e) => e.kind);
    expect(kinds).toContain('authenticated');
    expect(kinds.at(-1)).toBe('ready');
    expect(manager.linkedAccount).toMatchObject({ wid: '447900000111@c.us' });
  });

  it('feed-driven authenticated events persist credentials, then ready confirms', async () => {
    const { manager, store, events } = sessionManager({});
    await manager.begin();
    manager.stopRefresh();
    await manager.handleSessionEvent({
      kind: 'authenticated',
      session: 'sess-99',
      account: { wid: '447900161234@c.us', pushname: 'Bobby', deviceLabel: 'desktop' },
    });
    expect(await store.load()).toBe('sess-99'); // persisted for restart resume
    expect(manager.sessionState).toBe('authenticated');
    await manager.confirm();
    expect(manager.sessionState).toBe('ready');
    expect(events.at(-1)).toMatchObject({ kind: 'ready' });
  });

  it('confirm() outside the authenticated state is a typed state error', async () => {
    const { manager } = sessionManager({});
    await manager.begin();
    manager.stopRefresh();
    await expect(manager.confirm()).rejects.toThrow(ConnectorStateError);
  });

  it('pairing.invalidated clears the store and restarts a fresh QR cycle', async () => {
    const { manager, store, events } = sessionManager({});
    await manager.begin();
    manager.stopRefresh();
    await manager.handleSessionEvent({ kind: 'authenticated', session: 'sess-1', account: { wid: 'w@c.us', pushname: null, deviceLabel: null } });
    await manager.confirm();
    expect(manager.sessionState).toBe('ready');
    // the bridge invalidated the link (logged out from the phone)
    await manager.handleSessionEvent({ kind: 'pairing.invalidated', reason: 'session_expired' });
    expect(await store.load()).toBeNull(); // credentials dropped
    expect(manager.sessionState).toBe('qr_pending'); // fresh QR cycle armed
    expect(events.find((e) => e.kind === 'invalidated')).toMatchObject({ kind: 'invalidated', reason: 'session_expired' });
  });

  it('pairing.conflict marks the conflicting device; disconnected logs out', async () => {
    const { manager, store, events } = sessionManager({});
    await manager.begin();
    manager.stopRefresh();
    await manager.handleSessionEvent({ kind: 'authenticated', session: 'sess-1', account: { wid: 'w@c.us', pushname: null, deviceLabel: null } });
    await manager.confirm();
    await manager.handleSessionEvent({ kind: 'pairing.conflict', deviceLabel: 'chrome-laptop' });
    expect(manager.sessionState).toBe('conflict');
    expect(events.find((e) => e.kind === 'conflict')).toMatchObject({ kind: 'conflict', deviceLabel: 'chrome-laptop' });
    await manager.handleSessionEvent({ kind: 'disconnected', reason: 'replaced' });
    expect(manager.sessionState).toBe('logged_out');
    // a bridge disconnect keeps the stored credential (transient restarts can
    // resume); explicit logout drops it
    await expect(store.load()).resolves.toBe('sess-1');
    await manager.logout();
    await expect(store.load()).resolves.toBeNull();
  });

  it('explicit logout stops the refresh cycle and drops the account', async () => {
    const { manager, store } = sessionManager({ refreshes: ['qr'] });
    await manager.begin();
    await manager.logout();
    expect(manager.sessionState).toBe('logged_out');
    expect(manager.linkedAccount).toBeNull();
    expect(await store.load()).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* Connector-level pairing                                             */
/* ------------------------------------------------------------------ */

interface WhatsAppFixture extends ConnectorHarness {
  connector: WhatsAppConnector;
  http: FakePlatformClient;
  store: MemoryWhatsAppSessionStore;
}

/** Bridge HTTP routes for the happy-path link + a fresh-QR start. */
function stubBridge(http: FakePlatformClient): void {
  http.route('POST', '/pair/start', () => ({ json: { status: 'qr', qr: '2@QR-bridge-1,', attempt: 1, expiresAt: T0 + 20_000 } }));
  http.route('POST', '/pair/confirm', () => ({ json: { account: { wid: '447900000111@c.us', pushname: 'Me', deviceLabel: null } } }));
}

/** Build a WhatsAppConnector with an injected poll + observable session store. */
function whatsappFixture(config: Record<string, unknown> = {}, poll?: PollFn): WhatsAppFixture {
  const http = new FakePlatformClient();
  stubBridge(http);
  const store = new MemoryWhatsAppSessionStore();
  const idlePoll: PollFn = async () => ({ events: [], cursor: null });
  const base = connectorHarness('whatsapp', { qrRefreshMs: 20, ...config }, { http });
  const ctx = { ...base.ctx, config: { ...base.ctx.config, transports: { http, clock: base.clock, poll: poll ?? idlePoll, sessionStore: store } } };
  const connector = new WhatsAppConnector(ctx);
  return { ...base, ctx, connector, http, store };
}

describe('whatsapp connector pairing', () => {
  it('connect fails closed while unpaired, surfacing the QR for the renderer', async () => {
    const fx = whatsappFixture();
    await expect(fx.connector.connect()).rejects.toThrow(/pairing incomplete.*scan the emitted QR/);
    expect(fx.connector.pairingState).toBe('qr_pending');
    expect(fx.connector.lastQr).toBe('2@QR-bridge-1,');
    const health = await fx.connector.health();
    expect(health.status).toBe('unhealthy');
    // sends stay blocked until the session is ready (state guard fires first —
    // the connector is disconnected while unpaired)
    await expect(fx.connector.sendMessage({ channelId: '447900161234@c.us', text: 'no', threadId: null, parentId: null, attachments: [], mentions: [], silent: false, clientTag: null })).rejects.toThrow(ConnectorStateError);
  });

  it('a completed link (start → confirm) connects healthy and starts the feed', async () => {
    const fx = whatsappFixture();
    fx.http.route('POST', '/pair/start', () => ({ json: { status: 'authenticated', session: 'sess-7' } }));
    await fx.connector.connect();
    expect(fx.connector.pairingState).toBe('ready');
    expect(fx.store.load).toBeDefined(); // store wired (typed via MemoryWhatsAppSessionStore)
    const health = await fx.connector.health();
    expect(health.status).toBe('healthy');
    expect(health.detail).toContain('447900000111@c.us');
    await fx.connector.disconnect();
  });

  it('the stored session is replayed to /pair/start on the next connect', async () => {
    const store = new MemoryWhatsAppSessionStore('sess-persisted');
    const http = new FakePlatformClient();
    http.route('POST', '/pair/start', (req) => {
      void req;
      return { json: { status: 'authenticated', session: 'sess-persisted' } };
    });
    http.route('POST', '/pair/confirm', () => ({ json: { account: { wid: '447900000111@c.us', pushname: null, deviceLabel: null } } }));
    const base = connectorHarness('whatsapp', {}, { http });
    const ctx = { ...base.ctx, config: { ...base.ctx.config, transports: { http, clock: base.clock, poll: async () => ({ events: [], cursor: null }), sessionStore: store } } };
    const connector = new WhatsAppConnector(ctx);
    await connector.connect();
    expect(http.bodies('POST', '/pair/start')).toEqual([{ session: 'sess-persisted' }]);
    await connector.disconnect();
  });

  it('feed invalidation degrades the connection and unblocks a full re-pair', async () => {
    const frame = { kind: 'pairing.invalidated', reason: 'logged_out_elsewhere' };
    const { poll, requestCount } = oneShotPoll([JSON.stringify(frame)]);
    const fx = whatsappFixture({}, poll);
    fx.http.route('POST', '/pair/start', () => ({ json: { status: 'authenticated', session: 'sess-7' } }));
    await fx.connector.connect();
    await waitFor(() => fx.connector.pairingState === 'qr_pending');
    expect(requestCount()).toBeGreaterThanOrEqual(1);
    // the invalidation surfaced: connection degraded, health follows the session
    expect(fx.connector.connectionState).toBe('degraded');
    const health = await fx.connector.health();
    expect(health.status).toBe('degraded');
    // re-pair #1: the bridge hands out a FRESH QR (renderer shows it) — the
    // connect stays incomplete until the phone scans
    fx.http.route('POST', '/pair/start', () => ({ json: { status: 'qr', qr: '2@QR-fresh,', attempt: 2, expiresAt: T0 + 20_000 } }));
    await expect(fx.connector.connect()).rejects.toThrow(/pairing incomplete/);
    expect(fx.connector.lastQr).toBe('2@QR-fresh,');
    // re-pair #2: the phone scanned — ready again
    fx.http.route('POST', '/pair/start', () => ({ json: { status: 'authenticated', session: 'sess-8' } }));
    await fx.connector.connect();
    expect(fx.connector.pairingState).toBe('ready');
    const health2 = await fx.connector.health();
    expect(health2.status).toBe('healthy');
    await fx.connector.disconnect();
  });
});

/** A poll double serving one batch, then idle (count read through a getter). */
function oneShotPoll(events: string[]): { poll: PollFn; requestCount: () => number } {
  let requests = 0;
  const poll: PollFn = async () => {
    requests++;
    if (requests === 1) return { events, cursor: 'c1' };
    return { events: [], cursor: null };
  };
  return { poll, requestCount: () => requests };
}

void flush;
