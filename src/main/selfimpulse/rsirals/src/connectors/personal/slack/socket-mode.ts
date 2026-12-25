/**
 * Slack Socket Mode protocol (personal connector): the websocket envelope
 * protocol over the core ReconnectingWebSocketTransport. Handles the
 * `hello` handshake, `events_api` / `slash_commands` / `interactive`
 * envelopes (each MUST be acked by echoing the envelope_id), server pings
 * (answered with pongs), client keepalive pings via the core
 * HeartbeatKeeper, and replay dedup through a ResumeTracker so events
 * re-delivered after a reconnect are skipped exactly once.
 */
import {
  ReconnectingWebSocketTransport,
  type SocketDialer,
  type TransportClock,
  type TransportFrame,
} from '../../core/connection/transports.js';
import { HeartbeatKeeper } from '../../core/connection/heartbeat.js';
import { ResumeTracker } from '../../core/connection/cursor.js';
import { BackoffController, DEFAULT_BACKOFF_POLICIES } from '../../core/connection/backoff.js';
import { ConnectorStateError, ConnectorTransportError } from '../../core/errors/index.js';
import { SlackEventCallbackSchema, SlackSocketFrameSchema, type SlackEventCallback } from './schemas.js';

/** One dispatched Socket Mode event. */
export interface SlackSocketEvent {
  kind: 'event' | 'slash_command' | 'interactive';
  envelopeId: string;
  payload: unknown;
  at: number;
}

/** Options for the SocketModeClient. */
export interface SocketModeClientOptions {
  platform: string;
  /** Fetches the wss URL via apps.connections.open. */
  openConnection: (signal?: AbortSignal) => Promise<string>;
  dial: SocketDialer;
  clock: TransportClock;
  /** Dispatch a validated inbound event (already de-duplicated). */
  onEvent: (event: SlackSocketEvent) => void;
  /** Lifecycle events for state mapping (open/close/error). */
  onLifecycle?: (event: { kind: 'open' | 'close' | 'error'; at: number; detail?: string }) => void;
  /** Deduplication cursor tracker (event_ts keyed). */
  resumeTracker: ResumeTracker;
  /** Keepalive ping interval (ms, default 15s — Slack sends pings too). */
  pingIntervalMs?: number;
  /** Hello handshake timeout (ms, default 10s; null disables the guard). */
  helloTimeoutMs?: number | null;
  signal?: AbortSignal;
}

/**
 * SocketModeClient — Slack's Socket Mode over the core websocket transport.
 * The client owns one ReconnectingWebSocketTransport; every inbound frame is
 * schema-checked, acked, and dispatched. `connect()` resolves on `hello`.
 */
export class SocketModeClient {
  private transport: ReconnectingWebSocketTransport | null = null;
  private heartbeat: HeartbeatKeeper | null = null;
  private readonly opts: SocketModeClientOptions;
  private helloAt: number | null = null;
  private stopped = true;
  /** Bounded FIFO of recently processed event ids (replay dedup). */
  private readonly seenEventIds = new Map<string, number>();
  private static readonly SEEN_CAPACITY = 512;

  constructor(opts: SocketModeClientOptions) {
    this.opts = opts;
  }

  /** True once the server said hello on the current connection. */
  get connected(): boolean {
    return this.helloAt !== null && !this.stopped;
  }

  /** Last persisted event id (dedup cursor mirror, for diagnostics). */
  get lastCursor(): string | null {
    return this.lastEventId;
  }

  private lastEventId: string | null = null;

  /**
   * Dial the socket, wait for `hello`, then keep running in the background
   * (frames + reconnects handled by the transport loop).
   */
  async connect(signal?: AbortSignal): Promise<void> {
    if (this.connected) return;
    this.stopped = false;
    const url = await this.opts.openConnection(signal);
    let helloResolve: (() => void) | null = null;
    let helloReject: ((err: Error) => void) | null = null;
    const helloPromise = new Promise<void>((resolve, reject) => {
      helloResolve = resolve;
      helloReject = reject;
    });

    this.transport = new ReconnectingWebSocketTransport({
      platform: this.opts.platform,
      url,
      dial: this.opts.dial,
      clock: this.opts.clock,
      backoffPolicy: DEFAULT_BACKOFF_POLICIES.websocket,
      onFrame: (frame) => this.handleFrame(frame, { onHello: () => helloResolve?.() }),
      onLifecycle: (event) => {
        if (event.kind === 'error') {
          helloReject?.(new ConnectorTransportError(`socket mode error: ${event.detail ?? 'unknown'}`, this.opts.platform));
        }
        this.opts.onLifecycle?.(event);
      },
    });

    // The transport loop runs until stop(); connect() resolves on hello.
    void this.transport.start(signal ?? this.opts.signal).catch((e: unknown) => {
      helloReject?.(e instanceof Error ? e : new Error(String(e)));
    });

    // hello timeout guard (disabled with null; instant fake clocks pass null or
    // play `hello` before the sleep resolves)
    const timeoutMs = this.opts.helloTimeoutMs === undefined ? 10_000 : this.opts.helloTimeoutMs;
    if (timeoutMs !== null) {
      const guard = this.opts.clock.sleep(timeoutMs, signal).then(() => {
        if (this.helloAt === null) {
          helloReject?.(new ConnectorTransportError('socket mode hello timeout', this.opts.platform));
        }
      });
      void guard.catch(() => undefined);
    }

    await helloPromise;
    this.helloAt = this.opts.clock.now();
    this.startHeartbeat(signal);
  }

  /** Graceful shutdown (idempotent). */
  stop(reason = 'user-request'): void {
    if (this.stopped) return;
    this.stopped = true;
    this.heartbeat = null;
    this.helloAt = null;
    this.transport?.stop(reason);
    this.transport = null;
  }

  /** Send a raw JSON frame (throws when not connected). */
  send(data: string): void {
    if (!this.transport || this.helloAt === null) {
      throw new ConnectorStateError('socket mode is not connected', this.opts.platform, 'disconnected', 'connected');
    }
    this.transport.send(data);
  }

  /** Ack an envelope by echoing its id (Slack drops unacked envelopes after 3 retries). */
  ack(envelopeId: string): void {
    this.send(JSON.stringify({ envelope_id: envelopeId }));
  }

  /* ---------------- internals ---------------- */

  private handleFrame(frame: TransportFrame, hooks: { onHello?: () => void }): void {
    const parsed = SlackSocketFrameSchema.safeParse(JSON.parse(frame.data));
    if (!parsed.success) return; // ignore non-JSON / unknown frames (protocol says be lenient)
    const socketFrame = parsed.data;
    switch (socketFrame.type) {
      case 'hello':
        this.helloAt = frame.at;
        hooks.onHello?.();
        return;
      case 'ping':
        this.send(JSON.stringify({ type: 'pong', envelope_id: socketFrame.envelope_id }));
        return;
      case 'pong':
        this.heartbeat?.recordPong(frame.at);
        return;
      case 'events_api':
      case 'slash_commands':
      case 'interactive': {
        const envelopeId = socketFrame.envelope_id;
        if (envelopeId === null) return; // malformed envelope: nothing to ack
        this.ack(envelopeId);
        const kind = socketFrame.type === 'events_api' ? 'event' : socketFrame.type === 'slash_commands' ? 'slash_command' : 'interactive';
        if (kind === 'event') {
          const callback = this.parseEventCallback(socketFrame.payload);
          if (callback === null) return;
          if (this.seenEventIds.has(callback.event_id)) return; // replayed after reconnect: skip
          this.rememberEventId(callback.event_id, frame.at);
          this.lastEventId = callback.event_id;
          void this.opts.resumeTracker.advance(callback.event_id, frame.at, true);
          this.opts.onEvent({ kind, envelopeId, payload: callback, at: frame.at });
          return;
        }
        this.opts.onEvent({ kind, envelopeId, payload: socketFrame.payload, at: frame.at });
        return;
      }
      default:
        return; // unknown frame types are ignored per protocol leniency
    }
  }

  /** Parse + validate the events_api payload (SlackEventCallback shape). */
  private parseEventCallback(payload: unknown): SlackEventCallback | null {
    if (payload === null || typeof payload !== 'object') return null;
    const inner = payload as Record<string, unknown>;
    const parsed = SlackEventCallbackSchema.safeParse(inner['payload'] ?? inner);
    return parsed.success ? parsed.data : null;
  }

  /** Insert into the bounded seen-id ring (FIFO eviction at capacity). */
  private rememberEventId(eventId: string, at: number): void {
    this.seenEventIds.set(eventId, at);
    if (this.seenEventIds.size > SocketModeClient.SEEN_CAPACITY) {
      const oldest = this.seenEventIds.keys().next().value;
      if (oldest !== undefined) this.seenEventIds.delete(oldest);
    }
  }

  private startHeartbeat(signal?: AbortSignal): void {
    const interval = this.opts.pingIntervalMs ?? 15_000;
    this.heartbeat = new HeartbeatKeeper({
      platform: this.opts.platform,
      clock: this.opts.clock,
      intervalMs: interval,
      staleAfterMs: interval * 3,
      ping: () => {
        try {
          this.send(JSON.stringify({ type: 'ping' }));
          return true;
        } catch {
          return false;
        }
      },
      onStaleChange: (stale) => {
        if (stale) {
          this.opts.onLifecycle?.({ kind: 'error', at: this.opts.clock.now(), detail: 'socket mode stale: no pong' });
        }
      },
      signal,
    });
    void this.heartbeat.start().catch(() => undefined);
  }
}

/** Slack ts ("1234567890.123456") → epoch ms. */
export function tsToMs(ts: string | number): number {
  if (typeof ts === 'number') return ts;
  const [sec, frac = '0'] = ts.split('.');
  const ms = Number(sec) * 1000 + Number(frac.padEnd(3, '0').slice(0, 3));
  return Number.isFinite(ms) ? ms : 0;
}

/** Epoch ms → Slack ts (6-digit fractional precision). */
export function msToTs(ms: number): string {
  const sec = Math.floor(ms / 1000);
  const frac = String(ms % 1000).padStart(3, '0');
  return `${sec}.${frac}`;
}

/** Normalize a reaction emoji name (`thumbsup` ↔ `:thumbsup:`). */
export function slackReactionName(emoji: string): string {
  return emoji.replaceAll(':', '');
}

/** Expose backoff policy snapshot for diagnostics/tests. */
export function socketModeBackoffPolicy(): string {
  return new BackoffController(DEFAULT_BACKOFF_POLICIES.websocket).policySnapshot().jitter;
}
