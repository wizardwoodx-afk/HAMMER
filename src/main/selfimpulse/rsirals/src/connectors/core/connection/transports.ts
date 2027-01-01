/**
 * Transport abstractions: websocket (reconnecting, resume-aware), long-poll
 (cursor-driven) and webhook (HMAC-verified receiver). Real sockets and HTTP
 * live behind injected ports (`SocketLike`, `PollFn`, `WebhookVerifier`) so
 * domain logic stays SDK-free and the mock-kit can script every transport
 * offline. All loops are AbortSignal-cancellable.
 */
import { ConnectorTransportError } from '../errors/index.js';
import { hmacSha256, safeEqual } from '../../../core/utils/index.js';
import { BackoffController, DEFAULT_BACKOFF_POLICIES, type BackoffPolicy } from './backoff.js';
import { ConnectionStateMachine } from './state-machine.js';
import type { ConnectorEvent } from '../schemas/events.js';

/** Clock port for transports. */
export interface TransportClock {
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

/* ------------------------------------------------------------------ */
/* WebSocket                                                          */
/* ------------------------------------------------------------------ */

/** Minimal socket interface (real ws / mock-kit implement this). */
export interface SocketLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  /** Register handlers (implementation-defined once semantics). */
  on(event: 'open', cb: () => void): void;
  on(event: 'message', cb: (data: string) => void): void;
  on(event: 'close', cb: (code: number, reason: string) => void): void;
  on(event: 'error', cb: (err: Error) => void): void;
}

/** Factory that dials the platform socket. */
export type SocketDialer = (url: string, signal?: AbortSignal) => Promise<SocketLike>;

/** Message emitted to connector logic. */
export interface TransportFrame {
  /** Raw frame data. */
  data: string;
  /** Received timestamp. */
  at: number;
  /** Resume cursor carried by the transport, when present. */
  cursor?: string;
}

/** Options for the reconnecting websocket transport. */
export interface WebSocketTransportOptions {
  platform: string;
  url: string;
  dial: SocketDialer;
  clock: TransportClock;
  /** Handler for inbound frames. */
  onFrame: (frame: TransportFrame) => void;
  /** Handler for transport lifecycle events (mapped to ConnectorEvent by the bridge). */
  onLifecycle?: (event: { kind: 'open' | 'close' | 'error'; at: number; detail?: string }) => void;
  backoffPolicy?: BackoffPolicy;
  /** Max reconnect attempts before surfacing a fatal error (default Infinity). */
  maxAttempts?: number;
}

/**
 * ReconnectingWebSocketTransport — dial, dispatch frames, auto-reconnect
 * with jittered exponential backoff (state machine: disconnected →
 * connecting → connected → backoff). `stop()` cancels everything.
 */
export class ReconnectingWebSocketTransport {
  private readonly sm: ConnectionStateMachine;
  private readonly backoff: BackoffController;
  private socket: SocketLike | null = null;
  private stopped = false;

  constructor(private readonly opts: WebSocketTransportOptions) {
    this.sm = new ConnectionStateMachine({
      platform: opts.platform,
      onTransition: (e) => opts.onLifecycle?.({ kind: e.to === 'connected' ? 'open' : 'close', at: e.at, detail: e.reason ?? undefined }),
      clock: () => opts.clock.now(),
    });
    this.backoff = new BackoffController(opts.backoffPolicy ?? DEFAULT_BACKOFF_POLICIES.websocket);
  }

  /** Connection state snapshot. */
  state(): ReturnType<ConnectionStateMachine['snapshot']> {
    return this.sm.snapshot();
  }

  /** Start the transport loop (returns when stopped). */
  async start(signal?: AbortSignal): Promise<void> {
    this.stopped = false;
    let first = true;
    while (!this.stopped && !signal?.aborted) {
      if (!first) {
        const delay = this.backoff.next();
        await this.opts.clock.sleep(delay, signal).catch(() => undefined);
        if (this.stopped || signal?.aborted) return;
      }
      first = false;
      this.sm.beginConnect();
      try {
        this.socket = await this.opts.dial(this.opts.url, signal);
      } catch (e) {
        const detail = e instanceof Error ? e.message : String(e);
        this.opts.onLifecycle?.({ kind: 'error', at: this.opts.clock.now(), detail });
        if (this.sm.canTransition('backoff')) this.sm.markBackoff(detail);
        else this.sm.reset();
        const max = this.opts.maxAttempts ?? Number.POSITIVE_INFINITY;
        if (this.backoff.attempts() >= max) {
          throw new ConnectorTransportError(`websocket dial failed after ${this.backoff.attempts()} attempts`, this.opts.platform);
        }
        continue;
      }
      await new Promise<void>((resolve) => {
        const socket = this.socket;
        if (!socket) return resolve();
        let opened = false;
        socket.on('open', () => {
          // a play/server open racing stop(): the transport is already torn
          // down — ignore instead of attempting an illegal state transition
          if (this.stopped) return;
          // Do NOT resolve here: the transport parks on this connection until
          // it closes — resolving on open would re-dial while still connected.
          opened = true;
          this.sm.markConnected();
          this.backoff.reset();
        });
        socket.on('message', (data: string) => {
          this.opts.onFrame({ data, at: this.opts.clock.now() });
        });
        socket.on('close', (code: number, reason: string) => {
          if (this.stopped) {
            resolve();
            return;
          }
          this.opts.onLifecycle?.({ kind: 'close', at: this.opts.clock.now(), detail: `${code}: ${reason}` });
          if (this.sm.canTransition('backoff')) this.sm.markBackoff(`socket closed ${code}`);
          else if (this.sm.current !== 'disconnected') this.sm.reset();
          resolve();
        });
        socket.on('error', (err: Error) => {
          this.opts.onLifecycle?.({ kind: 'error', at: this.opts.clock.now(), detail: err.message });
          try {
            socket.close(1011, err.message);
          } catch {
            /* already closing */
          }
          if (!opened) resolve(); // error before open: never park on a dead socket
        });
      });
    }
  }

  /** Send a frame (throws when not connected). */
  send(data: string): void {
    if (!this.socket || this.sm.current !== 'connected') {
      throw new ConnectorTransportError('websocket not connected', this.opts.platform, { clean: false, retryable: true });
    }
    this.socket.send(data);
  }

  /** Stop + close the socket (idempotent). */
  stop(reason = 'user-request'): void {
    this.stopped = true;
    try {
      this.socket?.close(1000, reason);
    } catch {
      /* already closed */
    }
    this.socket = null;
    if (this.sm.current !== 'disconnected') this.sm.disconnect(reason);
  }
}

/* ------------------------------------------------------------------ */
/* Long-poll                                                          */
/* ------------------------------------------------------------------ */

/** One long-poll batch result. */
export interface PollBatch {
  /** Raw events (already serialized strings / objects). */
  events: string[];
  /** Cursor to acknowledge next poll with. */
  cursor: string | null;
  /** Server hint for the next poll delay (ms), when provided. */
  retryAfterMs?: number;
}

/** Poll function port (injected HTTP adapter or mock). */
export type PollFn = (cursor: string | null, signal?: AbortSignal) => Promise<PollBatch>;

/** Options for the long-poll transport. */
export interface LongPollTransportOptions {
  platform: string;
  poll: PollFn;
  clock: TransportClock;
  onFrame: (frame: TransportFrame) => void;
  onLifecycle?: (event: { kind: 'started' | 'stopped' | 'error'; at: number; detail?: string }) => void;
  /** Idle delay between empty polls (default 1s). */
  idleDelayMs?: number;
  /** Initial cursor (resume). */
  initialCursor?: string | null;
  signal?: AbortSignal;
}

/**
 * LongPollTransport — poll with cursor, dispatch frames, advance cursor,
 * brief sleep between batches. `stop()` cancels.
 */
export class LongPollTransport {
  private stopped = false;
  private cursor: string | null;
  private lastError: string | null = null;

  constructor(private readonly opts: LongPollTransportOptions) {
    this.cursor = opts.initialCursor ?? null;
  }

  /** Latest acknowledged cursor. */
  get resumeCursor(): string | null {
    return this.cursor;
  }

  /** Run the polling loop (returns when stopped/aborted). */
  async start(signal?: AbortSignal): Promise<void> {
    this.stopped = false;
    this.opts.onLifecycle?.({ kind: 'started', at: this.opts.clock.now() });
    while (!this.stopped && !signal?.aborted) {
      let batch: PollBatch;
      try {
        batch = await this.opts.poll(this.cursor, signal);
      } catch (e) {
        if (this.stopped || signal?.aborted) break;
        this.lastError = e instanceof Error ? e.message : String(e);
        this.opts.onLifecycle?.({ kind: 'error', at: this.opts.clock.now(), detail: this.lastError });
        await this.opts.clock.sleep(1000, signal).catch(() => undefined);
        continue;
      }
      for (const event of batch.events) {
        this.opts.onFrame({ data: event, at: this.opts.clock.now(), cursor: batch.cursor ?? undefined });
      }
      if (batch.cursor !== null && batch.cursor !== undefined) {
        this.cursor = batch.cursor;
      }
      if (batch.events.length === 0) {
        await this.opts.clock.sleep(this.opts.idleDelayMs ?? 1000, signal).catch(() => undefined);
      }
    }
    this.opts.onLifecycle?.({ kind: 'stopped', at: this.opts.clock.now(), detail: this.lastError ?? undefined });
  }

  /** Stop polling. */
  stop(): void {
    this.stopped = true;
  }

  /** Last poll error (for health). */
  error(): string | null {
    return this.lastError;
  }
}

/* ------------------------------------------------------------------ */
/* Webhook                                                            */
/* ------------------------------------------------------------------ */

/** Signature verification result. */
export interface SignatureCheck {
  ok: boolean;
  reason?: string;
}

/** Compute the Hex-HMAC-SHA256 over a webhook body. */
export function webhookSignature(secret: string, body: string, timestamp?: string): string {
  return hmacSha256(secret, timestamp !== undefined ? `${timestamp}.${body}` : body);
}

/** Verify a webhook signature in constant time (timing-safe). */
export function verifyWebhookSignature(secret: string, body: string, signature: string, timestamp?: string, maxAgeMs?: number, now?: number): SignatureCheck {
  if (signature.length === 0) return { ok: false, reason: 'missing signature' };
  const expected = webhookSignature(secret, body, timestamp);
  if (!safeEqual(expected, signature)) {
    return { ok: false, reason: 'signature mismatch' };
  }
  if (timestamp !== undefined && maxAgeMs !== undefined) {
    const ts = Number(timestamp);
    if (!Number.isFinite(ts)) return { ok: false, reason: 'bad timestamp' };
    const age = (now ?? Date.now()) - ts;
    if (age > maxAgeMs) return { ok: false, reason: `timestamp too old (${age}ms)` };
    if (age < -maxAgeMs) return { ok: false, reason: `timestamp in future (${age}ms)` };
  }
  return { ok: true };
}

/** Parsed webhook delivery. */
export interface WebhookDelivery {
  body: string;
  at: number;
  signature: string;
  timestamp?: string;
  headers: Readonly<Record<string, string>>;
}

/** Options for the webhook receiver transport. */
export interface WebhookTransportOptions {
  platform: string;
  /** Shared secret for HMAC verification. */
  secret: string;
  clock: TransportClock;
  onFrame: (frame: TransportFrame) => void;
  onRejected?: (delivery: WebhookDelivery, reason: string) => void;
  /** Anti-replay window (default 5 min). */
  maxAgeMs?: number;
}

/**
 * WebhookTransport — verifies + dispatches inbound webhook deliveries.
 * Unlike the other transports it is push-driven: the HTTP server hands each
 * delivery to `receive()`; invalid signatures are rejected (fail-closed) and
 * reported through `onRejected` for audit.
 */
export class WebhookTransport {
  private received = 0;
  private rejected = 0;
  private lastRejection: string | null = null;

  constructor(private readonly opts: WebhookTransportOptions) {}

  /** Process one delivery (returns true when accepted + dispatched). */
  receive(delivery: { body: string; signature: string; timestamp?: string; headers?: Record<string, string> }): boolean {
    const check = verifyWebhookSignature(
      this.opts.secret,
      delivery.body,
      delivery.signature,
      delivery.timestamp,
      this.opts.maxAgeMs ?? 5 * 60 * 1000,
      this.opts.clock.now(),
    );
    if (!check.ok) {
      this.rejected++;
      this.lastRejection = check.reason ?? 'rejected';
      this.opts.onRejected?.(
        { body: delivery.body, at: this.opts.clock.now(), signature: '[REDACTED]', timestamp: delivery.timestamp, headers: delivery.headers ?? {} },
        this.lastRejection,
      );
      return false;
    }
    this.received++;
    this.opts.onFrame({ data: delivery.body, at: this.opts.clock.now() });
    return true;
  }

  /** Stats for health reporting. */
  stats(): { received: number; rejected: number; lastRejection: string | null } {
    return { received: this.received, rejected: this.rejected, lastRejection: this.lastRejection };
  }
}

/** Map a transport lifecycle callback to the ConnectorEvent union (bridge helper). */
export function lifecycleToEvent(platform: string, kind: 'open' | 'close' | 'error', at: number, detail?: string): ConnectorEvent {
  if (kind === 'open') {
    return { type: 'connection.state', platform, from: 'connecting', to: 'connected', reason: 'resumed', at };
  }
  if (kind === 'close') {
    return { type: 'connection.state', platform, from: 'connected', to: 'backoff', reason: detail ?? 'error', at };
  }
  return { type: 'connection.state', platform, from: 'connected', to: 'degraded', reason: detail ?? 'error', at };
}
