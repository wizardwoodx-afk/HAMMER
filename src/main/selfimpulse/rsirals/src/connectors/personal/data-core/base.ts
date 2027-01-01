/**
 * Shared foundation for every personal-mode DATA connector: connection
 * lifecycle over the core ConnectionStateMachine, fail-closed safety gating
 * + audit through the core ConnectorSafetyBridge, record-change watcher fan-out
 * (into ctx.emit ConnectorEvents AND watchRecords handlers), and a
 * clock-driven incremental sync loop (cursor-resumed). The six DATA
 * connectors build on this so platform code only contains platform logic.
 */
import {
  ConnectorStateError,
} from '../../core/errors/index.js';
import { ConnectorSafetyBridge, type SafetyPolicyGate, type AuditSinkPort, type PiiScanPort } from '../../core/safety-bridge/bridge.js';
import { ConnectionStateMachine } from '../../core/connection/state-machine.js';
import type { CursorStore } from '../../core/connection/cursor.js';
import { MemoryCursorStore, ResumeTracker } from '../../core/connection/cursor.js';
import type {
  AppConnector,
  ConnectorCapabilities,
  ConnectorContext,
  ConnectorHealth,
  ConnectorMetadata,
  EventSubscription,
} from '../../core/ports.js';
import type { ConnectorEvent } from '../../core/schemas/events.js';
import type { NormalizedRecord, RecordChange, RecordKind } from '../../core/schemas/record.js';

/** Cancellable clock port (tests use a manually-advanced fake). */
export interface SyncClock {
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

/** System clock (real timers). */
export class SystemSyncClock implements SyncClock {
  now(): number {
    return Date.now();
  }

  async sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (ms <= 0) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, ms);
      signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(new Error('aborted'));
      }, { once: true });
    });
  }
}

/** Safety wiring handed in through connector config. */
export interface SafetyWiring {
  policyGate?: SafetyPolicyGate;
  auditSink?: AuditSinkPort;
  piiScan?: PiiScanPort;
}

/** Options common to all DATA connector constructors. */
export interface DataConnectorBaseOptions {
  /** Clock for the incremental sync loop (default: system clock). */
  clock?: SyncClock;
  /** Cursor persistence for incremental sync (default: in-memory). */
  cursors?: CursorStore;
  /** Incremental sync interval (ms, default 60_000). */
  syncIntervalMs?: number;
  /** Safety bridge components; destructive actions fail closed without a gate. */
  safety?: SafetyWiring;
}

/** Extract the shared option knobs from a raw connector config record. */
export function dataOptionsFromConfig(config: Record<string, unknown>): DataConnectorBaseOptions {
  const out: DataConnectorBaseOptions = {};
  if (typeof config['syncIntervalMs'] === 'number' && Number.isFinite(config['syncIntervalMs'])) {
    out.syncIntervalMs = config['syncIntervalMs'];
  }
  const safety = config['safety'];
  if (safety !== null && typeof safety === 'object') {
    const s = safety as Record<string, unknown>;
    const wiring: SafetyWiring = {};
    if (s['policyGate'] !== undefined) wiring.policyGate = s['policyGate'] as SafetyPolicyGate;
    if (s['auditSink'] !== undefined) wiring.auditSink = s['auditSink'] as AuditSinkPort;
    if (s['piiScan'] !== undefined) wiring.piiScan = s['piiScan'] as PiiScanPort;
    out.safety = wiring;
  }
  const cursors = config['cursorStore'];
  if (cursors !== null && typeof cursors === 'object' && typeof (cursors as CursorStore).put === 'function') {
    out.cursors = cursors as CursorStore;
  }
  const clock = config['clock'];
  if (clock !== null && typeof clock === 'object' && typeof (clock as SyncClock).now === 'function') {
    out.clock = clock as SyncClock;
  }
  return out;
}

/** One registered record watcher. */
interface WatcherEntry {
  id: string;
  handler: (change: { record: NormalizedRecord; change: RecordChange; at: number }) => void | Promise<void>;
  kinds: ReadonlySet<RecordKind> | null;
}

/**
 * BaseDataConnector — implements the AppConnector lifecycle + watcher +
 * safety plumbing shared by gmail/gdrive/gcalendar/github/notion/email-imap.
 * Subclasses implement the DataConnector record methods + a `runSync` hook the
 * polling loop calls to detect changes between polls.
 */
export abstract class BaseDataConnector implements AppConnector {
  readonly id: string;
  readonly mode = 'personal' as const;
  abstract readonly capabilities: ConnectorCapabilities;
  abstract readonly metadata: ConnectorMetadata;

  /** Platform id (mirror of metadata.platformId, safe in the constructor). */
  protected readonly platformId: string;

  protected readonly sm: ConnectionStateMachine;
  protected readonly bridge: ConnectorSafetyBridge;
  protected readonly clock: SyncClock;
  protected readonly tracker: ResumeTracker;
  /** Cursor store (shared with the platform-specific per-stream trackers). */
  protected readonly cursorStore: CursorStore;
  private readonly syncIntervalMs: number;
  private readonly watchers = new Map<string, WatcherEntry>();
  private watcherSeq = 0;
  private syncLoop: Promise<void> | null = null;
  private syncAbort: AbortController | null = null;
  private syncErrors = 0;
  private lastSyncCompletedAt: number | null = null;
  private readonly ctx: ConnectorContext;

  constructor(ctx: ConnectorContext, platformId: string, opts: DataConnectorBaseOptions = {}) {
    this.id = ctx.instanceId;
    this.ctx = ctx;
    this.platformId = platformId;
    this.clock = opts.clock ?? new SystemSyncClock();
    this.cursorStore = opts.cursors ?? new MemoryCursorStore();
    this.tracker = new ResumeTracker(platformId, this.cursorStore, 'records');
    this.syncIntervalMs = opts.syncIntervalMs ?? 60_000;
    this.sm = new ConnectionStateMachine({
      platform: this.platformId,
      clock: () => this.clock.now(),
      onTransition: (event) => this.ctx.emit(event),
    });
    this.bridge = new ConnectorSafetyBridge({
      platform: this.platformId,
      mode: 'personal',
      ...(opts.safety ?? {}),
      now: () => this.clock.now(),
    });
  }

  /* ---------------- AppConnector lifecycle ---------------- */

  /** Connect: probe the platform, then start the incremental sync loop. */
  async connect(signal?: AbortSignal): Promise<void> {
    if (this.sm.current === 'disconnected') {
      this.sm.beginConnect();
      await this.probe(signal);
      this.sm.markConnected();
      await this.bridge.recordLifecycle('connect', { instanceId: this.id });
    }
    this.startSyncLoop();
  }
  /** Disconnect: stop the sync loop, close platform resources. */
  async disconnect(reason = 'user-request'): Promise<void> {
    this.stopSyncLoop();
    if (this.sm.current !== 'disconnected') {
      this.sm.disconnect(reason);
      await this.bridge.recordLifecycle('disconnect', { instanceId: this.id, reason });
    }
    await this.closeResources(reason);
  }

  /** Cheap liveness probe (never throws — reports unhealthy instead). */
  async health(signal?: AbortSignal): Promise<ConnectorHealth> {
    const start = this.clock.now();
    if (!this.sm.isActive && this.sm.current !== 'connected') {
      return { status: 'unhealthy', detail: this.sm.current, checkedAt: this.clock.now() };
    }
    try {
      await this.probe(signal);
      return { status: 'healthy', latencyMs: this.clock.now() - start, checkedAt: this.clock.now() };
    } catch (e) {
      return { status: 'degraded', detail: e instanceof Error ? e.message : String(e), checkedAt: this.clock.now() };
    }
  }

  /** Throw when the connector is not active (guards every platform call). */
  protected requireActive(): void {
    if (!this.sm.isActive) {
      throw new ConnectorStateError(
        `${this.platformId} connector is not connected`,
        this.platformId,
        this.sm.current,
        this.sm.current,
      );
    }
  }

  /* ---------------- safety gate ---------------- */

  /**
   * Authorize a platform-mutating action through the policy gate
   * (fail-closed: no gate configured ⇒ no destructive actions).
   */
  protected async authorize(action: string, params: Record<string, unknown>, traceId?: string): Promise<void> {
    await this.bridge.authorizeOutbound({ kind: 'tool-call', name: action, params }, { traceId });
  }

  /** The bridge (exposed for advanced callers/tests). */
  get safetyBridge(): ConnectorSafetyBridge {
    return this.bridge;
  }

  /* ---------------- watcher fan-out ---------------- */

  /** Subscribe to record changes. */
  watchRecords(
    handler: (change: { record: NormalizedRecord; change: RecordChange; at: number }) => void | Promise<void>,
    opts?: { kinds?: readonly RecordKind[] },
  ): EventSubscription {
    const id = `watch-${++this.watcherSeq}`;
    this.watchers.set(id, {
      id,
      handler,
      kinds: opts?.kinds ? new Set(opts.kinds) : null,
    });
    return {
      id,
      unsubscribe: () => {
        this.watchers.delete(id);
      },
    };
  }

  /** Fire a record change into every matching watcher + the ctx event sink. */
  protected async fireRecordChange(record: NormalizedRecord, change: RecordChange, at = this.clock.now()): Promise<void> {
    for (const entry of [...this.watchers.values()]) {
      if (entry.kinds !== null && !entry.kinds.has(record.kind)) continue;
      await entry.handler({ record, change, at });
    }
    const event: ConnectorEvent = { type: 'record.changed', record, change, at };
    this.ctx.emit(event);
  }

  /** Number of attached watchers (health/tests). */
  watcherCount(): number {
    return this.watchers.size;
  }

  /* ---------------- incremental sync loop ---------------- */

  /** Latest cursor (opaque platform token; null = never synced). */
  async currentCursor(): Promise<string | null> {
    return this.tracker.current();
  }

  /** Last completed sync timestamp (null before the first sync). */
  get lastSyncAt(): number | null {
    return this.lastSyncCompletedAt;
  }

  /** Consecutive sync failures since the last success. */
  get consecutiveSyncErrors(): number {
    return this.syncErrors;
  }

  /** Run one incremental sync immediately (used by the loop + tests). */
  async syncOnce(signal?: AbortSignal): Promise<void> {
    const advanced = await this.runSync(signal);
    if (advanced !== null) {
      await this.tracker.advance(advanced, this.clock.now());
    }
    this.lastSyncCompletedAt = this.clock.now();
    this.syncErrors = 0;
  }

  /**
   * Platform-specific incremental sync: fetch changes past the current
   * cursor, fire record changes, return the advanced cursor (null = keep the
   * current cursor).
   */
  protected abstract runSync(signal?: AbortSignal): Promise<string | null>;

  /** Platform-specific liveness probe (throws when unreachable). */
  protected abstract probe(signal?: AbortSignal): Promise<void>;

  /** Release platform resources (default: nothing). */
  protected async closeResources(_reason: string): Promise<void> {
    void _reason;
  }

  /** Start the background sync loop (idempotent). */
  protected startSyncLoop(): void {
    if (this.syncLoop !== null) return;
    this.syncAbort = new AbortController();
    const signal = this.syncAbort.signal;
    const loop = async (): Promise<void> => {
      while (!signal.aborted && this.sm.isActive) {
        try {
          await this.syncOnce(signal);
        } catch (e) {
          this.syncErrors++;
          const detail = e instanceof Error ? e.message : String(e);
          this.ctx.emit({
            type: 'connection.state',
            platform: this.platformId,
            from: 'connected',
            to: 'degraded',
            reason: `sync error: ${detail}`,
            at: this.clock.now(),
          });
        }
        await this.clock.sleep(this.syncIntervalMs, signal).catch(() => undefined);
      }
    };
    this.syncLoop = loop().finally(() => {
      this.syncLoop = null;
    });
  }

  /** Stop the background sync loop (idempotent). */
  protected stopSyncLoop(): void {
    this.syncAbort?.abort();
    this.syncAbort = null;
  }

  /** Whether the background loop is running. */
  get syncLoopRunning(): boolean {
    return this.syncLoop !== null;
  }
}
