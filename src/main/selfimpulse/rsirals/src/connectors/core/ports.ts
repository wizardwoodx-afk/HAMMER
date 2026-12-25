/**
 * Canonical connector ports (connectors conventions). Every connector in
 * src/connectors/personal and src/connectors/enterprise implements one of
 * `AppConnector` / `ChannelConnector` / `DataConnector`, and every auth flow
 * implements `AuthProvider`. Real SDK/HTTP call paths stay behind these ports
 * so domain logic is SDK-free and mockable (mock-kit/ provides offline fakes).
 */
import type {
  ChannelInfo,
  DeliveryStatus,
  NormalizedMessage,
  NormalizedAttachment,
  NormalizedMention,
  PresenceStatus,
  SendMessageInput,
  SendResult,
} from './schemas/message.js';
import type {
  CreateRecordInput,
  NormalizedRecord,
  RecordChange,
  RecordKind,
  RecordPage,
  RecordPatch,
  RecordQuery,
} from './schemas/record.js';
import type {
  AuthKind,
  ConnectorMode,
  TokenBundle,
  TokenSummary,
} from './schemas/auth.js';
import type { ConnectorEvent } from './schemas/events.js';

/** Mode selector for the two connector suites. */
export type { ConnectorMode, AuthKind } from './schemas/auth.js';

/* ------------------------------------------------------------------ */
/* Capabilities + metadata + health                                    */
/* ------------------------------------------------------------------ */

/** What a connector can do, discovered at runtime (registry/ uses this). */
export interface ConnectorCapabilities {
  sendMessages: boolean;
  receiveMessages: boolean;
  /** Outbound typing indicators. */
  typing: boolean;
  /** Threads / replies. */
  threads: boolean;
  reactions: boolean;
  presence: boolean;
  /** Channel enumeration (listChannels). */
  channelEnumeration: boolean;
  editMessages: boolean;
  deleteMessages: boolean;
  /** Resolve @handles ↔ platform user ids. */
  mentionLookup: boolean;
  /** Records CRUD (DataConnector). */
  dataRecords: boolean;
  fileUpload: boolean;
  /** Server-side history fetch (used by resume). */
  history: boolean;
  /** Platform hard limits (drives chunking etc.). */
  maxMessageLength: number;
  maxAttachments: number;
  maxFileSizeBytes: number;
}

/** Static descriptor of a connector implementation. */
export interface ConnectorMetadata {
  /** Platform id, e.g. 'slack' | 'discord' | 'telegram' | 'jira'. */
  platformId: string;
  displayName: string;
  description: string;
  mode: ConnectorMode;
  /** Implementation version. */
  version: string;
  /** Auth kinds usable with this platform. */
  authKinds: readonly AuthKind[];
  /** Feature keywords for discovery ('threads', 'voice', ...). */
  features: readonly string[];
  docsUrl?: string;
}

/** Health snapshot reported by every connector. */
export interface ConnectorHealth {
  status: 'healthy' | 'degraded' | 'unhealthy' | 'unknown';
  detail?: string;
  /** Round-trip latency of the probe (ms), when measured. */
  latencyMs?: number;
  checkedAt: number;
  /** Uptime of the current connection (ms), when connected. */
  connectedForMs?: number;
}

/* ------------------------------------------------------------------ */
/* AppConnector — the base port                                        */
/* ------------------------------------------------------------------ */

/** Cancellation handle returned by event subscriptions. */
export interface EventSubscription {
  readonly id: string;
  unsubscribe(): void;
}

/**
 * Base port every connector implements: lifecycle + capability discovery.
 * Implementations MUST be idempotent on connect/disconnect and cancellable
 * via AbortSignal.
 */
export interface AppConnector {
  readonly id: string;
  readonly mode: ConnectorMode;
  readonly capabilities: ConnectorCapabilities;
  readonly metadata: ConnectorMetadata;

  /** Establish the connection (idempotent; resolves when connected). */
  connect(signal?: AbortSignal): Promise<void>;
  /** Tear down (idempotent; `reason` lands in connection events). */
  disconnect(reason?: string): Promise<void>;
  /** Cheap liveness probe (must not throw — report unhealthy instead). */
  health(signal?: AbortSignal): Promise<ConnectorHealth>;
}

/* ------------------------------------------------------------------ */
/* ChannelConnector — chat platforms                                   */
/* ------------------------------------------------------------------ */

/** Where a message lives (channel / thread context). */
export interface MessageTarget {
  channelId: string;
  /** Thread root id when replying inside a thread. */
  threadId?: string | null;
  /** Direct parent message id for nested replies. */
  parentId?: string | null;
}

/** Outbound reaction input. */
export interface ReactionInput extends MessageTarget {
  messageId: string;
  emoji: string;
}

/** Presence of specific users (when the platform exposes it). */
export interface UserPresence {
  platformUserId: string;
  status: PresenceStatus;
  lastActiveAt?: number;
}

/** Message history page (cursor-based). */
export interface MessageHistoryPage {
  messages: NormalizedMessage[];
  /** Cursor for older messages (null = start reached). */
  cursor: string | null;
  hasMore: boolean;
}

/**
 * Chat platform port: send/receive messages, typing indicators,
 * threads/replies, reactions, presence and channel enumeration.
 */
export interface ChannelConnector extends AppConnector {
  /** Send a message (text + attachments + mentions). May chunk on limits. */
  sendMessage(input: SendMessageInput, signal?: AbortSignal): Promise<SendResult>;
  /** Edit an existing message. Throws when edit windows are exceeded. */
  editMessage(target: MessageTarget & { messageId: string }, text: string, signal?: AbortSignal): Promise<NormalizedMessage>;
  /** Delete (tombstone) a message. */
  deleteMessage(target: MessageTarget & { messageId: string }, signal?: AbortSignal): Promise<void>;

  /** Fire a typing indicator for ~durationMs (platform default when omitted). */
  setTyping(channelId: string, threadId?: string | null, durationMs?: number, signal?: AbortSignal): Promise<void>;

  /** Add/remove a reaction. */
  addReaction(input: ReactionInput, signal?: AbortSignal): Promise<void>;
  removeReaction(input: ReactionInput, signal?: AbortSignal): Promise<void>;

  /** Enumerate channels the connector can see. */
  listChannels(signal?: AbortSignal): Promise<ChannelInfo[]>;

  /** Resolve a username or platform id into a normalized mention (mentionLookup). */
  resolveMention(query: { username?: string; platformUserId?: string }, signal?: AbortSignal): Promise<NormalizedMention | null>;

  /** Subscribe to inbound events (messages, typing, presence, reactions...). */
  receive(handler: (event: ConnectorEvent) => void | Promise<void>): EventSubscription;

  /** Fetch history for resume (capability `history`). */
  fetchHistory(channelId: string, opts?: { cursor?: string | null; limit?: number; threadId?: string | null }, signal?: AbortSignal): Promise<MessageHistoryPage>;

  /** Presence for specific users (capability `presence`). Throws when unsupported. */
  presence(userIds: readonly string[], signal?: AbortSignal): Promise<UserPresence[]>;

  /** Update delivery status of an outbound message (capability `receiveMessages`). */
  updateDeliveryStatus(channelId: string, messageId: string, status: DeliveryStatus, at?: number): void;
}

/* ------------------------------------------------------------------ */
/* DataConnector — tasks/docs/tickets/files/events                    */
/* ------------------------------------------------------------------ */

/** Data-platform port: CRUD over NormalizedRecord + change watching. */
export interface DataConnector extends AppConnector {
  /** List records matching a query (paginated). */
  listRecords(query: RecordQuery, signal?: AbortSignal): Promise<RecordPage>;
  /** Fetch one record or null. */
  getRecord(kind: RecordKind, id: string, signal?: AbortSignal): Promise<NormalizedRecord | null>;
  /** Create a record; returns the platform-persisted envelope. */
  createRecord(input: CreateRecordInput, signal?: AbortSignal): Promise<NormalizedRecord>;
  /** Patch a record; returns the updated envelope. */
  updateRecord(kind: RecordKind, id: string, patch: RecordPatch, signal?: AbortSignal): Promise<NormalizedRecord>;
  /** Delete a record (soft-delete when the platform only supports it). */
  deleteRecord(kind: RecordKind, id: string, signal?: AbortSignal): Promise<void>;
  /** Subscribe to record changes (webhook/poll driven). */
  watchRecords(
    handler: (change: { record: NormalizedRecord; change: RecordChange; at: number }) => void | Promise<void>,
    opts?: { kinds?: readonly RecordKind[] },
  ): EventSubscription;
}

/* ------------------------------------------------------------------ */
/* AuthProvider — token lifecycle                                      */
/* ------------------------------------------------------------------ */

/** On-behalf-of user context (enterprise OBO). */
export interface OnBehalfOfUser {
  /** Platform/tenant user id the action runs for. */
  platformUserId: string;
  /** Optional narrower scope set. */
  scopes?: readonly string[];
  /** Optional tenant/domain when multi-tenant. */
  tenantId?: string;
}

/**
 * Token lifecycle port. Implementations own a single credential; tokens are
 * never logged, never appear in errors, and are persisted only through the
 * encrypted token store (auth/token-store).
 */
export interface AuthProvider {
  /** Provider instance id (stable across refreshes). */
  readonly id: string;
  readonly platformId: string;
  readonly kind: AuthKind;
  /** Requested scopes (may differ from granted — see TokenBundle). */
  readonly scopes: readonly string[];

  /** Get a usable token (refreshing first when expired/near-expiry). */
  acquire(signal?: AbortSignal): Promise<TokenBundle>;
  /** Force a refresh regardless of expiry; throws when unrecoverable. */
  refresh(signal?: AbortSignal): Promise<TokenBundle>;
  /** Drop cached credentials (revocation, manual logout). */
  invalidate(reason?: string): Promise<void>;

  /** Current expiry (epoch ms) when known. */
  readonly expiresAt: number | null;
  /** Redacted projection for logs/telemetry. */
  summary(): TokenSummary;

  /** Enterprise: exchange for a user-scoped token (OBO). Optional. */
  onBehalfOf?(user: OnBehalfOfUser, signal?: AbortSignal): Promise<TokenBundle>;
}

/** Factory signature used by the registry to create providers. */
export type AuthProviderFactory = (ctx: AuthProviderContext) => AuthProvider;

/** Context handed to factories (config-driven enablement). */
export interface AuthProviderContext {
  platformId: string;
  mode: ConnectorMode;
  /** Raw provider config (validated by the platform's own schema). */
  config: Record<string, unknown>;
}

/* ------------------------------------------------------------------ */
/* Connector context (composition helpers shared by implementations)    */
/* ------------------------------------------------------------------ */

/** Everything a connector implementation receives from the registry. */
export interface ConnectorContext {
  /** Instance id (platform + mode derived, unique per instantiation). */
  instanceId: string;
  /** Auth provider wired into this instance. */
  auth: AuthProvider;
  /** Platform-specific config (already validated upstream). */
  config: Record<string, unknown>;
  /** Inbound event sink (safety bridge forwards to the core EventBus). */
  emit(event: ConnectorEvent): void;
}

/** Connector factory signature. */
export type ConnectorFactory<T extends AppConnector = AppConnector> = (ctx: ConnectorContext) => T;

/** Shared attachment/mention shorthand used by implementations. */
export type { NormalizedAttachment, NormalizedMention, NormalizedMessage, SendResult, SendMessageInput, ChannelInfo };
export type {
  CreateRecordInput,
  NormalizedRecord,
  RecordKind,
  RecordPage,
  RecordPatch,
  RecordQuery,
  RecordChange,
} from './schemas/record.js';
export type { TokenBundle, TokenSummary } from './schemas/auth.js';
export type { ConnectorEvent, ConnectionState } from './schemas/events.js';
