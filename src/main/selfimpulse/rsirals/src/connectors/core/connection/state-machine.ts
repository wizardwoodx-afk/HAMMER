/**
 * Connection state machine: disconnected → connecting → connected →
 * degraded → backoff, with guarded transitions, illegal-transition errors,
 * attempt tracking and observability callbacks. Every transport lifecycle
 * (websocket / long-poll / webhook) drives this machine so reconnect
 * behavior is uniform across connectors.
 */
import { ConnectorStateError } from '../errors/index.js';
import type { ConnectionEvent, ConnectionState } from '../schemas/events.js';

/** Legal transition table. `degraded → degraded` is allowed: repeated
 * degradation causes while already degraded accumulate (see degradedReasons). */
export const CONNECTION_TRANSITIONS: Readonly<Record<ConnectionState, readonly ConnectionState[]>> = {
  disconnected: ['connecting'],
  connecting: ['connected', 'degraded', 'backoff', 'disconnected'],
  connected: ['degraded', 'backoff', 'disconnected'],
  degraded: ['connected', 'degraded', 'backoff', 'disconnected'],
  backoff: ['connecting', 'disconnected'],
};

/** Why a transition happened (lands in events + audit). */
export type TransitionReason = 'user-request' | 'connect-started' | 'connected' | 'degraded' | 'reconnect-scheduled' | 'error' | 'aborted' | 'resumed';

/** Observability callback. */
export type TransitionListener = (event: ConnectionEvent & { at: number }) => void;

/** Snapshot of the machine's current state. */
export interface ConnectionStateSnapshot {
  state: ConnectionState;
  /** Consecutive failed connect attempts (reset on connected). */
  attempts: number;
  lastConnectedAt: number | null;
  lastDisconnectedAt: number | null;
  connectedForMs: number | null;
  degradedReasons: readonly string[];
  lastError: string | null;
}

/** Machine options. */
export interface ConnectionStateMachineOptions {
  platform: string;
  /** Emit on every transition. */
  onTransition?: TransitionListener;
  /** Emit on rejected (illegal) transitions instead of throwing. */
  onInvalidTransition?: (from: ConnectionState, to: ConnectionState) => void;
  clock?: () => number;
}

/**
 * ConnectionStateMachine — single source of truth for a connector's
 * connection lifecycle. `transition` enforces the table and emits
 * ConnectionEvents; `requireState` guards API calls (e.g. send while
 * connected).
 */
export class ConnectionStateMachine {
  private state: ConnectionState = 'disconnected';
  private attempts = 0;
  private lastConnectedAt: number | null = null;
  private lastDisconnectedAt: number | null = null;
  private degradedReasons: string[] = [];
  private lastError: string | null = null;
  private readonly opts: ConnectionStateMachineOptions;
  private readonly now: () => number;

  constructor(opts: ConnectionStateMachineOptions) {
    this.opts = opts;
    this.now = opts.clock ?? Date.now;
  }

  /** Current state. */
  get current(): ConnectionState {
    return this.state;
  }

  /** True when messages can flow right now (connected or degraded). */
  get isActive(): boolean {
    return this.state === 'connected' || this.state === 'degraded';
  }

  /** Check whether a transition is legal from the current state. */
  canTransition(to: ConnectionState): boolean {
    return CONNECTION_TRANSITIONS[this.state].includes(to);
  }

  /** Perform a guarded transition; throws ConnectorStateError when illegal. */
  transition(to: ConnectionState, reason: TransitionReason, detail?: { error?: string; degradedReason?: string }): ConnectionEvent {
    if (!this.canTransition(to)) {
      if (this.opts.onInvalidTransition) {
        this.opts.onInvalidTransition(this.state, to);
        // synthesize a no-op event so callers can keep flowing
        return this.noopEvent(reason);
      }
      throw new ConnectorStateError(
        `illegal connection transition '${this.state}' → '${to}' (${reason})`,
        this.opts.platform,
        this.state,
        to,
      );
    }
    const from = this.state;
    const at = this.now();
    if (detail?.error) this.lastError = detail.error;
    switch (to) {
      case 'connecting':
        this.attempts++;
        break;
      case 'connected':
        this.attempts = 0;
        this.lastConnectedAt = at;
        this.degradedReasons = [];
        break;
      case 'degraded':
        if (detail?.degradedReason) this.degradedReasons.push(detail.degradedReason);
        break;
      case 'backoff':
        // attempts were already counted by 'connecting'
        break;
      case 'disconnected':
        this.lastDisconnectedAt = at;
        this.degradedReasons = [];
        break;
    }
    this.state = to;
    const event: ConnectionEvent = {
      type: 'connection.state',
      platform: this.opts.platform,
      from,
      to,
      reason,
      at,
    };
    this.opts.onTransition?.(event);
    return event;
  }

  /** Convenience: start a connect attempt (disconnected/backoff → connecting). */
  beginConnect(): ConnectionEvent {
    return this.transition('connecting', 'connect-started');
  }

  /** Convenience: mark connected. */
  markConnected(): ConnectionEvent {
    return this.transition('connected', 'connected');
  }

  /** Convenience: mark degraded (still usable). */
  markDegraded(cause: string): ConnectionEvent {
    return this.transition('degraded', 'degraded', { degradedReason: cause });
  }

  /** Convenience: connection lost → schedule reconnect (backoff). */
  markBackoff(cause?: string): ConnectionEvent {
    return this.transition('backoff', 'reconnect-scheduled', { error: cause });
  }

  /** Convenience: final teardown. */
  disconnect(reason = 'user-request'): ConnectionEvent {
    return this.transition('disconnected', 'user-request', { error: reason === 'user-request' ? undefined : reason });
  }

  /** Throw unless the machine is in one of the required states. */
  requireState(...states: readonly ConnectionState[]): void {
    if (!states.includes(this.state)) {
      throw new ConnectorStateError(
        `operation requires connection state [${states.join('|')}] but is '${this.state}'`,
        this.opts.platform,
        this.state,
        states.join('|'),
      );
    }
  }

  /** True when the current connection has been up for at least `ms`. */
  stableFor(ms: number): boolean {
    if (this.lastConnectedAt === null) return false;
    if (this.state !== 'connected') return false;
    return this.now() - this.lastConnectedAt >= ms;
  }

  /** Full snapshot. */
  snapshot(): ConnectionStateSnapshot {
    const connectedForMs =
      this.state === 'connected' && this.lastConnectedAt !== null ? this.now() - this.lastConnectedAt : null;
    return {
      state: this.state,
      attempts: this.attempts,
      lastConnectedAt: this.lastConnectedAt,
      lastDisconnectedAt: this.lastDisconnectedAt,
      connectedForMs,
      degradedReasons: [...this.degradedReasons],
      lastError: this.lastError,
    };
  }

  /** Reset to disconnected silently (used after abort, before rebuild). */
  reset(): void {
    this.state = 'disconnected';
    this.attempts = 0;
    this.degradedReasons = [];
    this.lastError = null;
  }

  private noopEvent(reason: TransitionReason): ConnectionEvent {
    return {
      type: 'connection.state',
      platform: this.opts.platform,
      from: this.state,
      to: this.state,
      reason,
      at: this.now(),
    };
  }
}
