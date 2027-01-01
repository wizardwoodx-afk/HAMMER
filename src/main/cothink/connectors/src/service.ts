/**
 * Connector service: account lifecycle plus a single sync path.
 *
 * An account is not a permission. Syncing requires a consent scope, and the
 * adapter only sees the payload the caller already obtained under that scope.
 * The sync path honors the connection's backoff window, persists the
 * adapter's cursor and provider revision, and records failures into
 * exponential backoff. Disconnect goes through the lifecycle: grants die
 * immediately, and the user's deletion choice governs indexed content.
 */

import {
  workspaceId,
  type ConnectorAccount,
  type ConnectorEventHint,
  type DisconnectChoice,
} from "@co-think/contracts";
import type { ConnectorRepository, ConnectorSyncStateRepository } from "@co-think/storage";
import type { WorkspaceSignal } from "@co-think/proactivity";
import {
  CONNECTOR_CATALOG,
  connectorDefinition,
  type ConnectorAdapter,
  type ConnectorDefinition,
  type ConnectorSignalDraft,
} from "./catalog.js";
import { CalendarIcsAdapter, FileChangesAdapter, LocalTasksAdapter } from "./adapters.js";
import { SyncStateManager } from "./sync-state.js";
import { ConnectorLifecycle, type ContentPurger, type SourceRevoker } from "./lifecycle.js";
import { hintsFromEvents, type RawEventInput } from "./events.js";

export interface ConnectorView {
  readonly definition: ConnectorDefinition;
  readonly account: ConnectorAccount | null;
}

export interface SyncResult {
  readonly signals: readonly WorkspaceSignal[];
  readonly drafts: readonly ConnectorSignalDraft[];
  readonly account: ConnectorAccount;
  /** True when the sync was skipped because the backoff window is open. */
  readonly backedOff: boolean;
  readonly retryAfterMs: number;
}

export interface ConnectorServiceOptions {
  readonly repository: ConnectorRepository;
  readonly syncStates?: ConnectorSyncStateRepository | null;
  readonly sourceRevoker?: SourceRevoker | null;
  readonly contentPurger?: ContentPurger | null;
}

export class ConnectorService {
  private readonly repository: ConnectorRepository;
  private readonly adapters = new Map<string, ConnectorAdapter>();
  readonly syncState: SyncStateManager | null;
  readonly lifecycle: ConnectorLifecycle;

  constructor(options: ConnectorServiceOptions) {
    this.repository = options.repository;
    this.syncState =
      options.syncStates !== undefined && options.syncStates !== null
        ? new SyncStateManager({ states: options.syncStates })
        : null;
    this.lifecycle = new ConnectorLifecycle({
      accounts: options.repository,
      sourceRevoker: options.sourceRevoker ?? null,
      contentPurger: options.contentPurger ?? null,
    });
    this.register(new CalendarIcsAdapter());
    this.register(new LocalTasksAdapter());
    this.register(new FileChangesAdapter());
  }

  register(adapter: ConnectorAdapter): void {
    this.adapters.set(adapter.connectorId, adapter);
  }

  catalog(): readonly ConnectorView[] {
    const accounts = this.repository.list();
    return CONNECTOR_CATALOG.map((definition) => ({
      definition,
      account: accounts.find((entry) => entry.connectorId === definition.connectorId) ?? null,
    }));
  }

  list(): readonly ConnectorAccount[] {
    return this.repository.list();
  }

  addAccount(input: {
    connectorId: string;
    displayName: string;
    now: string;
    scopes?: readonly string[];
  }): ConnectorAccount {
    const definition = connectorDefinition(input.connectorId);
    if (definition === null) {
      throw new Error(`Unknown connector: ${input.connectorId}`);
    }
    const existing = this.repository.list().find((entry) => entry.connectorId === input.connectorId);
    const account: ConnectorAccount = {
      id: existing?.id ?? workspaceId("conn"),
      connectorId: definition.connectorId,
      displayName: input.displayName.trim().slice(0, 200) || definition.name,
      status: "connected",
      scopes: [...(input.scopes ?? definition.scopes)],
      kind: definition.kind,
      lastSyncAt: existing?.lastSyncAt ?? null,
      lastError: null,
      createdAt: existing?.createdAt ?? input.now,
      updatedAt: input.now,
      metadata: {},
    };
    this.repository.upsert(account);
    return account;
  }

  /**
   * Disconnect through the lifecycle. Grants are revoked immediately; the
   * deletion choice governs indexed content and sync memory.
   */
  disconnect(accountId: string, choice: DisconnectChoice, now: string): boolean {
    const result = this.lifecycle.disconnect(accountId, choice, now);
    if (result.revokedGrants && choice === "purge" && this.syncState !== null) {
      this.syncState.forget(accountId);
    }
    return result.account !== null;
  }

  /** Reduce raw provider events to refresh hints; events are never instructions. */
  eventHints(accountId: string, events: readonly RawEventInput[]): {
    hints: readonly ConnectorEventHint[];
    rejected: readonly string[];
  } {
    return hintsFromEvents(accountId, events);
  }

  /** Sync one account with a caller-supplied, already-permitted payload. */
  async sync(accountId: string, payload: string, consentScope: string, now: string): Promise<SyncResult> {
    const account = this.repository.get(accountId);
    if (account === null) {
      throw new Error("That connector account does not exist.");
    }
    if (account.status === "disconnected") {
      throw new Error("Connect the account before syncing it.");
    }
    if (consentScope.trim().length === 0) {
      throw new Error("A connector sync needs an explicit consent scope.");
    }
    const adapter = this.adapters.get(account.connectorId);
    if (adapter === undefined) {
      throw new Error(`No adapter is registered for ${account.connectorId}.`);
    }

    // Backoff gate: a failing connection waits its window out.
    const state = this.syncState?.state(accountId, now) ?? null;
    const gate = this.syncState?.canSync(accountId, now) ?? { allowed: true, retryAfterMs: 0 };
    if (!gate.allowed) {
      return {
        signals: [],
        drafts: [],
        account,
        backedOff: true,
        retryAfterMs: gate.retryAfterMs,
      };
    }

    try {
      const output = await adapter.sync({
        account,
        now,
        payload,
        consentScope,
        cursor: state?.cursor ?? null,
        providerRevision: state?.providerRevision ?? null,
      });
      this.repository.markSync(accountId, now);
      this.syncState?.recordSuccess({
        accountId,
        now,
        cursor: output.cursor !== undefined ? output.cursor : undefined,
        providerRevision: output.providerRevision !== undefined ? output.providerRevision : undefined,
      });
      const updated = this.repository.get(accountId) ?? account;
      return {
        drafts: output.drafts,
        signals: output.drafts.map((draft) => toSignal(draft, account, consentScope)),
        account: updated,
        backedOff: false,
        retryAfterMs: 0,
      };
    } catch (error) {
      this.repository.setStatus(accountId, "error", now, (error as Error).message.slice(0, 1000));
      this.syncState?.recordFailure(accountId, now, (error as Error).message);
      throw error;
    }
  }
}

export function toSignal(draft: ConnectorSignalDraft, account: ConnectorAccount, consentScope: string): WorkspaceSignal {
  return {
    id: `sig-${account.id}-${draft.dedupeKey}`.slice(0, 200),
    kind: draft.kind,
    at: draft.at,
    title: draft.title.slice(0, 300),
    summary: draft.summary.slice(0, 4000),
    goalId: draft.goalId ?? null,
    provenance: draft.provenance,
    eventIds: [],
    metadata: draft.metadata ?? {},
    consentScope,
    dedupeKey: draft.dedupeKey,
  };
}
