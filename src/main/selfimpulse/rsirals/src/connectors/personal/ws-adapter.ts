/**
 * WHATWG WebSocket → core SocketLike adapter (personal connectors): the
 * production websocket dialer for Slack Socket Mode and the Discord gateway.
 * Both platforms' real-time channels run over the core websocket transport,
 * which accepts a `SocketDialer`; this file provides the dialer backed by the
 * standard WHATWG WebSocket API (Node ≥ 22 global, Electron renderer, or any
 * injected constructor). Message payloads are JSON strings.
 */
import type { SocketDialer, SocketLike } from '../core/connection/transports.js';
import { ConnectorTransportError } from '../core/errors/index.js';

/** Minimal structural type of the WHATWG WebSocket API we need. */
interface WebSocketLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  readyState: number;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

/** Constructor signature of the WHATWG WebSocket API. */
export type WebSocketConstructor = new (url: string) => WebSocketLike;

/** Options for the adapter. */
export interface BrowserSocketDialerOptions {
  /** The WebSocket constructor (defaults to globalThis.WebSocket when present). */
  ctor?: WebSocketConstructor;
  /** Platform id for error tagging. */
  platform: string;
}

/**
 * BrowserSocketAdapter — implements the core SocketLike port over the WHATWG
 * WebSocket API (string frames only).
 */
export class BrowserSocketAdapter implements SocketLike {
  private readonly socket: WebSocketLike;

  constructor(socket: WebSocketLike) {
    this.socket = socket;
  }

  send(data: string): void {
    this.socket.send(data);
  }

  close(code = 1000, reason = 'client-close'): void {
    this.socket.close(code, reason);
  }

  on(event: 'open', cb: () => void): void;
  on(event: 'message', cb: (data: string) => void): void;
  on(event: 'close', cb: (code: number, reason: string) => void): void;
  on(event: 'error', cb: (err: Error) => void): void;
  on(event: string, cb: (...args: never[]) => void): void {
    switch (event) {
      case 'open':
        this.socket.onopen = () => (cb as unknown as () => void)();
        return;
      case 'message':
        this.socket.onmessage = (frame: { data: unknown }): void => {
          const data = typeof frame.data === 'string' ? frame.data : JSON.stringify(frame.data);
          (cb as unknown as (data: string) => void)(data);
        };
        return;
      case 'close':
        this.socket.onclose = (frame: { code?: number; reason?: string }): void => {
          (cb as unknown as (code: number, reason: string) => void)(frame.code ?? 1000, frame.reason ?? 'closed');
        };
        return;
      case 'error':
        this.socket.onerror = (): void => {
          (cb as unknown as (err: Error) => void)(new Error('websocket error'));
        };
        return;
      default:
        return;
    }
  }
}

/**
 * Build a SocketDialer from the WHATWG WebSocket API. Throws a typed
 * transport error when no constructor is available (Node < 22 without the
 * global — the host app must inject one).
 */
export function browserSocketDialer(opts: BrowserSocketDialerOptions): SocketDialer {
  const ctor = opts.ctor ?? (globalThis as { WebSocket?: WebSocketConstructor }).WebSocket;
  if (!ctor) {
    return async () => {
      throw new ConnectorTransportError(
        `no WebSocket implementation available for ${opts.platform}: inject one via config`,
        opts.platform,
        { clean: false, retryable: false },
      );
    };
  }
  return async (url: string): Promise<SocketLike> => {
    const socket = new ctor(url);
    return new BrowserSocketAdapter(socket);
  };
}
