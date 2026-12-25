/**
 * WhatsApp session lifecycle (personal connector): the QR-pairing state
 * machine — logged_out → qr_pending (QR events emitted for the Electron
 * renderer) → authenticated (credentials persisted via the session store) →
 * ready (multi-device linked), with re-pair on invalidation (stored session
 * cleared, fresh QR cycle) and conflict detection (another device took the
 * link). Session credentials are opaque strings: persisted through the
 * WhatsAppSessionStore port, never logged, never in errors.
 */
import { ConnectorStateError } from '../../core/errors/index.js';
import type { WhatsAppAccount, WhatsAppSessionEvent } from './schemas.js';

/** Lifecycle states. */
export type WhatsAppSessionState =
  | 'logged_out'
  | 'qr_pending'
  | 'authenticated'
  | 'ready'
  | 'conflict'
  | 'invalidated';

/** QR event payload for the renderer (the QR string to render). */
export interface QrEvent {
  qr: string;
  attempt: number;
  /** Wall clock when this QR expires (renderer countdown). */
  expiresAt: number;
}

/** Lifecycle events for the connector + UI. */
export type WhatsAppSessionLifecycleEvent =
  | { kind: 'qr'; at: number; qr: QrEvent }
  | { kind: 'authenticated'; at: number; account: WhatsAppAccount }
  | { kind: 'ready'; at: number; account: WhatsAppAccount }
  | { kind: 'invalidated'; at: number; reason: string }
  | { kind: 'conflict'; at: number; deviceLabel: string | null }
  | { kind: 'logged_out'; at: number; reason: string };

/** Session persistence port (credentials are opaque base64). */
export interface WhatsAppSessionStore {
  load(): Promise<string | null>;
  save(session: string): Promise<void>;
  clear(): Promise<void>;
}

/** In-memory session store (tests + ephemeral mode). */
export class MemoryWhatsAppSessionStore implements WhatsAppSessionStore {
  private session: string | null = null;
  constructor(initial: string | null = null) {
    this.session = initial;
  }
  async load(): Promise<string | null> {
    return this.session;
  }
  async save(session: string): Promise<void> {
    this.session = session;
  }
  async clear(): Promise<void> {
    this.session = null;
  }
}

/** Bridge pairing port (implemented by WhatsAppBridgeApi). */
export interface PairingPort {
  startPairing(storedSession: string | null, signal?: AbortSignal): Promise<{
    status: 'qr' | 'authenticated';
    qr: string | null;
    attempt: number;
    expiresAt: number | null;
    session: string | null;
  }>;
  refreshQr(attempt: number, signal?: AbortSignal): Promise<{ status: 'qr' | 'authenticated' | 'timeout'; qr: string | null; attempt: number }>;
  confirmReady(signal?: AbortSignal): Promise<WhatsAppAccount>;
}

/** Session manager options. */
export interface WhatsAppSessionManagerOptions {
  store: WhatsAppSessionStore;
  pairing: PairingPort;
  clock: { now(): number };
  /** QR refresh interval (ms). */
  qrRefreshMs: number;
  onEvent: (event: WhatsAppSessionLifecycleEvent) => void;
}

/**
 * WhatsAppSessionManager — owns the pairing lifecycle. The connector boots it
 * with `begin()`: a still-valid stored session short-circuits the QR cycle;
 * otherwise QR codes are fetched, emitted, and refreshed until the bridge
 * reports `authenticated` (the phone scanned). `handleSessionEvent` folds
 * feed events into transitions, incl. invalidation → automatic re-pair.
 */
export class WhatsAppSessionManager {
  private state: WhatsAppSessionState = 'logged_out';
  private account: WhatsAppAccount | null = null;
  private qrAttempt = 0;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly opts: WhatsAppSessionManagerOptions) {}

  /** Current lifecycle state. */
  get sessionState(): WhatsAppSessionState {
    return this.state;
  }

  /** The linked account (multi-device model). */
  get linkedAccount(): WhatsAppAccount | null {
    return this.account;
  }

  /** Begin pairing: stored session → authenticated/ready; else QR cycle. */
  async begin(signal?: AbortSignal): Promise<void> {
    if (this.state === 'ready') return;
    const stored = await this.opts.store.load();
    const start = await this.opts.pairing.startPairing(stored, signal);
    if (start.status === 'authenticated' && start.session !== null) {
      this.transition('authenticated', { kind: 'authenticated', at: this.opts.clock.now(), account: accountOf(start.session) });
      await this.opts.store.save(start.session);
      await this.confirm(signal);
      return;
    }
    this.state = 'qr_pending';
    await this.emitQr(start.qr ?? '', start.attempt, start.expiresAt ?? this.opts.clock.now() + this.opts.qrRefreshMs);
  }

  /** Emit one QR (called by begin + the refresh cycle + tests). */
  async emitQr(qr: string, attempt: number, expiresAt: number): Promise<void> {
    this.qrAttempt = attempt;
    this.opts.onEvent({ kind: 'qr', at: this.opts.clock.now(), qr: { qr, attempt, expiresAt } });
    this.scheduleRefresh();
  }

  /** Confirm the authenticated session is fully linked → ready. */
  async confirm(signal?: AbortSignal): Promise<void> {
    if (this.state !== 'authenticated') {
      throw new ConnectorStateError(`cannot confirm a session in state '${this.state}'`, 'whatsapp', this.state, 'authenticated');
    }
    this.account = await this.opts.pairing.confirmReady(signal);
    this.transition('ready', { kind: 'ready', at: this.opts.clock.now(), account: this.account });
  }

  /** Fold one bridge session event into the lifecycle. */
  async handleSessionEvent(event: WhatsAppSessionEvent): Promise<void> {
    switch (event.kind) {
      case 'qr': {
        if (this.state === 'qr_pending' || this.state === 'logged_out') {
          this.state = 'qr_pending';
          this.opts.onEvent({
            kind: 'qr',
            at: this.opts.clock.now(),
            qr: { qr: event.qr, attempt: event.attempt, expiresAt: event.expiresAt },
          });
        }
        return;
      }
      case 'authenticated': {
        await this.opts.store.save(event.session);
        this.account = event.account;
        this.transition('authenticated', { kind: 'authenticated', at: this.opts.clock.now(), account: event.account });
        return;
      }
      case 'ready': {
        this.account = event.account;
        this.transition('ready', { kind: 'ready', at: this.opts.clock.now(), account: event.account });
        return;
      }
      case 'pairing.invalidated': {
        // re-pair on invalidation: clear credentials, fresh QR cycle
        await this.opts.store.clear();
        this.account = null;
        this.state = 'invalidated';
        this.opts.onEvent({ kind: 'invalidated', at: this.opts.clock.now(), reason: event.reason });
        this.state = 'qr_pending';
        return;
      }
      case 'pairing.conflict': {
        this.state = 'conflict';
        this.opts.onEvent({ kind: 'conflict', at: this.opts.clock.now(), deviceLabel: event.deviceLabel });
        return;
      }
      case 'disconnected': {
        this.opts.onEvent({ kind: 'logged_out', at: this.opts.clock.now(), reason: event.reason });
        this.state = 'logged_out';
        return;
      }
      default:
        return;
    }
  }

  /** Explicit logout. */
  async logout(): Promise<void> {
    this.stopRefresh();
    await this.opts.store.clear();
    this.account = null;
    this.state = 'logged_out';
  }

  /** Stop the QR refresh cycle. */
  stopRefresh(): void {
    if (this.refreshTimer !== null) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
  }

  /** Current QR attempt counter (diagnostics + tests). */
  get attempts(): number {
    return this.qrAttempt;
  }

  /** Require the linked session to be ready (send-path guard). */
  requireReady(): void {
    if (this.state !== 'ready') {
      throw new ConnectorStateError(`whatsapp session is '${this.state}' (QR pairing incomplete)`, 'whatsapp', this.state, 'ready');
    }
  }

  private scheduleRefresh(): void {
    this.stopRefresh();
    this.refreshTimer = setTimeout(() => {
      void (async () => {
        const next = await this.opts.pairing.refreshQr(this.qrAttempt + 1);
        if (next.status === 'authenticated') {
          // the phone scanned between refreshes: finish the pairing here
          await this.completeScan();
          return;
        }
        if (next.status === 'qr' && next.qr !== null) {
          await this.emitQr(next.qr, next.attempt, this.opts.clock.now() + this.opts.qrRefreshMs);
        }
      })().catch(() => undefined);
    }, this.opts.qrRefreshMs);
  }

  /**
   * A refresh cycle reported the scan completed: transition to authenticated
   * (account unknown until /pair/confirm) and confirm readiness. When the
   * bridge is not fully linked yet, fall back to the QR cycle and retry.
   */
  private async completeScan(): Promise<void> {
    if (this.state !== 'authenticated' && this.state !== 'ready') {
      this.state = 'authenticated';
      this.opts.onEvent({
        kind: 'authenticated',
        at: this.opts.clock.now(),
        account: this.account ?? { wid: 'me@c.us', pushname: null, deviceLabel: null },
      });
    }
    try {
      await this.confirm();
    } catch {
      this.state = 'qr_pending';
      this.scheduleRefresh();
    }
  }

  private transition(to: WhatsAppSessionState, event: WhatsAppSessionLifecycleEvent): void {
    this.state = to;
    this.opts.onEvent(event);
  }
}

/** Derive a stable pseudo-account when the bridge only returns a session id. */
function accountOf(session: string): WhatsAppAccount {
  return { wid: `me-${session.length}@c.us`, pushname: null, deviceLabel: null };
}
