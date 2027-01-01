/**
 * Discord gateway client (personal connector): discord.js-style gateway
 * protocol over the core websocket transport — IDENTIFY after HELLO, heartbeats
 * via the core HeartbeatKeeper, sequence tracking, READY capture (session_id +
 * guild permissions), RESUME after scripted disconnects (session_id + seq),
 * INVALID_SESSION fallback to a fresh IDENTIFY, and DISPATCH fan-out to typed
 * handlers (Discord API v10 §Gateway Events).
 */
import {
  ReconnectingWebSocketTransport,
  type SocketDialer,
  type TransportClock,
  type TransportFrame,
} from '../../core/connection/transports.js';
import { HeartbeatKeeper } from '../../core/connection/heartbeat.js';
import { DEFAULT_BACKOFF_POLICIES } from '../../core/connection/backoff.js';
import { ConnectorStateError, ConnectorTransportError } from '../../core/errors/index.js';
import {
  DiscordGatewayFrameSchema,
  DiscordReadySchema,
  hasPermission,
  intentsMask,
  type DiscordIntentName,
  type DiscordPermissionName,
  type DiscordReady,
} from './schemas.js';

/** A validated DISPATCH event (t + d + sequence). */
export interface DiscordDispatch {
  t: string;
  s: number;
  d: unknown;
  at: number;
}

/** Gateway options. */
export interface GatewayClientOptions {
  platform: string;
  /** WSS URL (from GET /gateway/bot). */
  gatewayUrl: string;
  /** Bot token (Bot-authorized; sent only in IDENTIFY/RESUME frames). */
  token: string;
  intents: readonly DiscordIntentName[];
  dial: SocketDialer;
  clock: TransportClock;
  /** DISPATCH fan-out (schema validation happens in the connector's mapper). */
  onDispatch: (dispatch: DiscordDispatch) => void;
  onLifecycle?: (event: { kind: 'open' | 'close' | 'error'; at: number; detail?: string }) => void;
  /** READY notification (session captured). */
  onReady?: (ready: DiscordReady) => void;
  /** Hello timeout guard (default 10s; null disables). */
  helloTimeoutMs?: number | null;
  signal?: AbortSignal;
}

/**
 * GatewayClient — the realtime half of the Discord connector. Owns one
 * reconnecting websocket transport; maintains the session (id + last sequence
 * number) so reconnects RESUME instead of replaying history. Heartbeats run
 * on the interval the HELLO frame dictates; missing ACKs mark staleness.
 */
export class GatewayClient {
  private transport: ReconnectingWebSocketTransport | null = null;
  private heartbeat: HeartbeatKeeper | null = null;
  private heartbeatIntervalMs = 41_250;
  private readonly opts: GatewayClientOptions;
  private sessionId: string | null = null;
  private lastSeq: number | null = null;
  private ready: DiscordReady | null = null;
  private identified = false;
  private stopped = true;

  constructor(opts: GatewayClientOptions) {
    this.opts = opts;
  }

  /** True after READY on the current session. */
  get isReady(): boolean {
    return this.ready !== null && !this.stopped;
  }

  /** Session id (for RESUME + diagnostics). */
  get session(): string | null {
    return this.sessionId;
  }

  /** Last dispatch sequence number (RESUME cursor). */
  get sequence(): number | null {
    return this.lastSeq;
  }

  /** The captured READY payload (self user + guild permission bitfields). */
  get readyPayload(): DiscordReady | null {
    return this.ready;
  }

  /** Connect: run the transport, wait for READY. Resolves when identified. */
  async connect(signal?: AbortSignal): Promise<void> {
    if (this.isReady) return;
    this.stopped = false;
    let readyResolve: (() => void) | null = null;
    let readyReject: ((err: Error) => void) | null = null;
    const readyPromise = new Promise<void>((resolve, reject) => {
      readyResolve = resolve;
      readyReject = reject;
    });
    const version = 10;
    const url = `${this.opts.gatewayUrl}?v=${version}&encoding=json`;

    this.transport = new ReconnectingWebSocketTransport({
      platform: this.opts.platform,
      url,
      dial: this.opts.dial,
      clock: this.opts.clock,
      backoffPolicy: DEFAULT_BACKOFF_POLICIES.websocket,
      onFrame: (frame) => this.handleFrame(frame, () => readyResolve?.()),
      onLifecycle: (event) => {
        if (event.kind === 'open') {
          // (re)connected: RESUME when a session exists, IDENTIFY otherwise
          this.identified = false;
          try {
            if (this.sessionId !== null && this.lastSeq !== null) {
              this.sendResume();
            } else {
              this.sendIdentify();
            }
            this.identified = true;
          } catch {
            // socket open but transport state lags: HELLO retries the identify
          }
        }
        this.opts.onLifecycle?.(event);
      },
    });

    void this.transport.start(signal ?? this.opts.signal).catch((e: unknown) => {
      readyReject?.(e instanceof Error ? e : new Error(String(e)));
    });

    const timeoutMs = this.opts.helloTimeoutMs === undefined ? 10_000 : this.opts.helloTimeoutMs;
    if (timeoutMs !== null) {
      void this.opts.clock
        .sleep(timeoutMs, signal)
        .then(() => {
          if (this.ready === null) {
            readyReject?.(new ConnectorTransportError('gateway READY timeout', this.opts.platform));
          }
        })
        .catch(() => undefined);
    }
    await readyPromise;
    this.startHeartbeat(signal);
  }

  /** Stop the gateway (idempotent). */
  stop(reason = 'user-request'): void {
    if (this.stopped) return;
    this.stopped = true;
    this.heartbeat?.stop();
    this.heartbeat = null;
    this.transport?.stop(reason);
    this.transport = null;
  }

  /** Send a raw JSON gateway frame (throws when not connected). */
  send(data: string): void {
    this.transport?.send(data);
  }

  /** Check a guild permission against the READY base bitfields. */
  guildPermission(guildId: string, permission: DiscordPermissionName): boolean {
    const guild = this.ready?.guilds.find((g) => g.id === guildId);
    if (!guild) return false;
    return hasPermission(guild.permissions, permission);
  }

  /* ---------------- internals ---------------- */

  private handleFrame(frame: TransportFrame, onReady: () => void): void {
    const parsed = DiscordGatewayFrameSchema.safeParse(JSON.parse(frame.data));
    if (!parsed.success) return; // tolerate unknown frames (protocol leniency)
    const gw = parsed.data;
    if (gw.s !== null) this.lastSeq = gw.s;
    switch (gw.op) {
      case 10: {
        // HELLO: heartbeat interval (+ identify when the open handler could not)
        const hello = (gw.d as { heartbeat_interval?: number } | null) ?? {};
        this.heartbeatIntervalMs = typeof hello.heartbeat_interval === 'number' ? hello.heartbeat_interval : 41_250;
        try {
          if (!this.identified) {
            if (this.sessionId !== null && this.lastSeq !== null) {
              this.sendResume();
            } else {
              this.sendIdentify();
            }
            this.identified = true;
          }
        } catch {
          // transport not connected yet: the open handler identifies
        }
        return;
      }
      case 0: {
        if (gw.t === null) return;
        if (gw.t === 'READY') {
          const ready = DiscordReadySchema.safeParse(gw.d);
          if (!ready.success) return;
          this.ready = ready.data;
          this.sessionId = ready.data.session_id;
          this.opts.onReady?.(ready.data);
          onReady();
          return;
        }
        if (gw.t === 'RESUMED') {
          // replay complete: surface the resume to dispatch subscribers
          // (discord.js emits 'resumed'; callers ignore it like any unsubscribed type)
          this.opts.onDispatch({ t: gw.t, s: gw.s ?? this.lastSeq ?? 0, d: gw.d, at: frame.at });
          return;
        }
        this.opts.onDispatch({ t: gw.t, s: gw.s ?? this.lastSeq ?? 0, d: gw.d, at: frame.at });
        return;
      }
      case 1: {
        // server-requested heartbeat: reply immediately with the current seq
        this.send(JSON.stringify({ op: 1, d: this.lastSeq }));
        return;
      }
      case 7: {
        // RECONNECT: the server closes the socket right after this op. We do
        // NOT stop the transport (that would end its reconnect loop) — surface
        // the request; the scripted/server close drives the RESUME cycle.
        this.opts.onLifecycle?.({ kind: 'close', at: frame.at, detail: 'server-requested-reconnect' });
        return;
      }
      case 9: {
        // INVALID_SESSION: d===false → session dead, re-identify fresh
        this.sessionId = null;
        this.lastSeq = null;
        this.ready = null;
        const d = gw.d;
        if (d === true) {
          // d===true: session may resume after a short wait
          void this.opts.clock.sleep(2_000).then(() => {
            try {
              this.sendIdentify();
            } catch {
              /* transport reconnects */
            }
          });
        }
        return;
      }
      case 11: {
        this.heartbeat?.recordPong(frame.at);
        return;
      }
      default:
        return;
    }
  }

  private sendIdentify(): void {
    this.send(
      JSON.stringify({
        op: 2,
        d: {
          token: this.opts.token,
          intents: intentsMask(this.opts.intents),
          properties: { os: 'linux', browser: 'rsirals', device: 'rsirals' },
        },
      }),
    );
  }

  private sendResume(): void {
    this.send(
      JSON.stringify({
        op: 6,
        d: { token: this.opts.token, session_id: this.sessionId, seq: this.lastSeq },
      }),
    );
  }

  private startHeartbeat(signal?: AbortSignal): void {
    const interval = this.heartbeatIntervalMs;
    this.heartbeat = new HeartbeatKeeper({
      platform: this.opts.platform,
      clock: this.opts.clock,
      intervalMs: interval,
      staleAfterMs: interval * 3,
      ping: () => {
        try {
          this.send(JSON.stringify({ op: 1, d: this.lastSeq }));
          return true;
        } catch {
          return false;
        }
      },
      onStaleChange: (stale) => {
        if (stale) this.opts.onLifecycle?.({ kind: 'error', at: this.opts.clock.now(), detail: 'gateway stale: no heartbeat ack' });
      },
      signal,
    });
    void this.heartbeat.start().catch(() => undefined);
  }
}

/** Ensure the gateway is ready (lifecycle guard for callers). */
export function requireGatewayReady(gateway: GatewayClient, platform: string): void {
  if (!gateway.isReady) {
    throw new ConnectorStateError('discord gateway is not READY', platform, 'connecting', 'connected');
  }
}
