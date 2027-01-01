/**
 * Gmail personal connector (OAuth2 + PKCE user consent): implements the core
 * DataConnector port over the Gmail REST API — labels list/get, message
 * listing with Gmail `q` search + pageToken cursors, full fetches with MIME
 * parsing, send via the RFC 2822 builder, mark read/unread (label modify),
 * policy-gated trash, thread access, and change detection via the historyId
 * feed (watch() attempted first, graceful historyId-polling fallback). All
 * destructive actions pass the core safety bridge (fail-closed).
 */
import { BaseDataConnector, dataOptionsFromConfig, type DataConnectorBaseOptions } from '../data-core/base.js';
import type {
  ConnectorCapabilities,
  ConnectorContext,
  ConnectorMetadata,
  DataConnector,
} from '../../core/ports.js';
import type {
  CreateRecordInput,
  NormalizedRecord,
  RecordKind,
  RecordPage,
  RecordPatch,
  RecordQuery,
} from '../../core/schemas/record.js';
import { NormalizedRecordSchema } from '../../core/schemas/record.js';
import {
  ConnectorError,
  ConnectorValidationError,
} from '../../core/errors/index.js';
import { OAuth2PkceFlow, type OAuth2ProviderConfig, type OAuthHttpClient } from '../../core/auth/oauth2.js';
import { fromBase64 } from '../../../core/utils/index.js';
import { GmailHttpClient, type GmailLabel, type GmailPlatformClient, type GmailThread } from './client.js';
import { fetchHttpFetch } from '../data-core/http.js';
import { buildRfc2822, type OutgoingAttachment } from './rfc2822.js';
import { encodeBase64Url, type ParsedEmail } from './mime.js';
import { buildSearchQuery, mapGmailMessage, parsedEmailOf } from './mappers.js';

/** Gmail record kinds served by this connector. */
export const GMAIL_KINDS: readonly RecordKind[] = ['note'];

/** Gmail connector config schema (validated from ctx.config). */
export interface GmailConnectorConfig {
  /** Authorized sender address (required for RFC 2822 From:). */
  emailAddress: string;
  /** Pub/Sub topic for gmail.watch (empty = poll history only). */
  watchTopic?: string;
  /** Label ids to restrict listing to (default INBOX). */
  labelIds?: string[];
  /** Extra Gmail labels treated as record filters. */
  includeSpamTrash?: boolean;
}

/** Outbound email input (createRecord with kind 'note'). */
export interface SendEmailInput {
  to: string[];
  cc?: string[];
  subject: string;
  text: string;
  html?: string;
  attachments?: OutgoingAttachment[];
  threadId?: string | null;
  inReplyTo?: string | null;
}

/** Parse + validate the gmail config record. */
export function parseGmailConfig(config: Record<string, unknown>): GmailConnectorConfig {
  const emailAddress = config['emailAddress'];
  if (typeof emailAddress !== 'string' || emailAddress.length === 0) {
    throw new ConnectorValidationError('gmail config requires a string emailAddress', 'gmail', [
      { path: 'emailAddress', message: 'string required (the consented account address)' },
    ]);
  }
  const watchTopic = config['watchTopic'];
  const labelIds = config['labelIds'];
  return {
    emailAddress,
    watchTopic: typeof watchTopic === 'string' ? watchTopic : undefined,
    labelIds: Array.isArray(labelIds) ? labelIds.map(String) : undefined,
    includeSpamTrash: config['includeSpamTrash'] === true,
  };
}

/** Gmail connector options (platform client injectable for tests). */
export interface GmailConnectorOptions extends DataConnectorBaseOptions {
  client?: GmailPlatformClient;
}

/** Capabilities: a read/write mail platform surfaced as records. */
export function gmailCapabilities(): ConnectorCapabilities {
  return {
    sendMessages: true,
    receiveMessages: false,
    typing: false,
    threads: true,
    reactions: false,
    presence: false,
    channelEnumeration: true,
    editMessages: false,
    deleteMessages: true,
    mentionLookup: false,
    dataRecords: true,
    fileUpload: true,
    history: true,
    maxMessageLength: 1_000_000,
    maxAttachments: 25,
    maxFileSizeBytes: 25 * 1024 * 1024,
  };
}

/**
 * GmailConnector — the personal Gmail DataConnector.
 */
export class GmailConnector extends BaseDataConnector implements DataConnector {
  readonly capabilities = gmailCapabilities();
  readonly metadata: ConnectorMetadata = {
    platformId: 'gmail',
    displayName: 'Gmail (personal)',
    description: 'Personal Gmail: messages, labels, threads, send + trash, historyId sync',
    mode: 'personal',
    version: '1.0.0',
    authKinds: ['oauth2-pkce'],
    features: ['labels', 'threads', 'mime-parse', 'rfc2822-send', 'historyId-sync', 'watch-stub'],
    docsUrl: 'https://developers.google.com/gmail/api/reference/rest',
  };

  readonly config: GmailConnectorConfig;
  private readonly client: GmailPlatformClient;
  private labelNames = new Map<string, string>();
  private labelsLoaded = false;
  private watchActive = false;

  constructor(ctx: ConnectorContext, opts: GmailConnectorOptions = {}) {
    super(ctx, 'gmail', { ...dataOptionsFromConfig(ctx.config), ...opts });
    this.config = parseGmailConfig(ctx.config);
    this.client = opts.client ?? new GmailHttpClient({
      auth: ctx.auth,
      fetch: fetchHttpFetch,
      now: () => this.clock.now(),
    });
  }

  /* ---------------- DataConnector: reads ---------------- */

  /** List messages as note records (q search + pageToken cursor). */
  async listRecords(query: RecordQuery, signal?: AbortSignal): Promise<RecordPage> {
    this.requireActive();
    const q = buildSearchQuery({
      search: query.search,
      updatedSince: query.updatedSince,
      labelIds: this.config.labelIds,
    });
    const page = await this.client.listMessages(
      { q: q.length > 0 ? q : undefined, labelIds: this.config.labelIds, maxResults: query.limit, pageToken: query.cursor },
      signal,
    );
    await this.ensureLabels(signal);
    const records: NormalizedRecord[] = [];
    for (const item of page.messages) {
      const full = await this.client.getMessage(item.id, 'full', signal);
      if (full === null) continue;
      records.push(mapGmailMessage(full, this.labelNames));
    }
    return {
      records,
      cursor: page.nextPageToken,
      hasMore: page.nextPageToken !== null,
    };
  }

  /** Fetch one message (full MIME parse). */
  async getRecord(kind: RecordKind, id: string, signal?: AbortSignal): Promise<NormalizedRecord | null> {
    this.requireActive();
    this.assertKind(kind);
    const message = await this.client.getMessage(id, 'full', signal);
    if (message === null) return null;
    await this.ensureLabels(signal);
    return mapGmailMessage(message, this.labelNames);
  }

  /* ---------------- DataConnector: writes ---------------- */

  /** createRecord(kind 'note') = send an email (policy gated). */
  async createRecord(input: CreateRecordInput, signal?: AbortSignal): Promise<NormalizedRecord> {
    this.requireActive();
    this.assertKind(input.kind);
    const fields = (input.fields ?? {}) as Partial<SendEmailInput>;
    const to = emailsOfActors(input.assignees);
    if (to.length === 0) {
      throw new ConnectorValidationError('gmail createRecord requires recipient emails in assignees', 'gmail', [
        { path: 'assignees', message: 'at least one recipient email required' },
      ]);
    }
    const attachments = attachmentsFromInput(fields.attachments);
    await this.authorize('connector.gmail.sendMessage', {
      from: this.config.emailAddress,
      to,
      subject: input.title.slice(0, 200),
      attachments: attachments.length,
      bytes: attachments.reduce((n, a) => n + a.content.length, 0),
    });
    const built = buildRfc2822({
      from: this.config.emailAddress,
      to,
      cc: fields.cc,
      subject: input.title,
      text: input.description,
      html: fields.html,
      attachments,
      inReplyTo: fields.inReplyTo ?? null,
      at: this.clock.now(),
    });
    const sent = await this.client.sendMessage(encodeBase64Url(new TextEncoder().encode(built.raw)), fields.threadId ?? null, signal);
    const record = this.sentRecord(sent.id, sent.threadId, to, input.title, input.description);
    await this.fireRecordChange(record, 'created');
    return record;
  }

  /** updateRecord — fieldPatch: { unread?: boolean, addLabels?: string[], removeLabels?: string[] }. */
  async updateRecord(kind: RecordKind, id: string, patch: RecordPatch, signal?: AbortSignal): Promise<NormalizedRecord> {
    this.requireActive();
    this.assertKind(kind);
    const fieldPatch = patch.fieldPatch ?? {};
    const addLabels: string[] = [];
    const removeLabels: string[] = [];
    if (fieldPatch['unread'] === true) addLabels.push('UNREAD');
    if (fieldPatch['unread'] === false) removeLabels.push('UNREAD');
    if (Array.isArray(fieldPatch['addLabels'])) addLabels.push(...(fieldPatch['addLabels'] as string[]).map(String));
    if (Array.isArray(fieldPatch['removeLabels'])) removeLabels.push(...(fieldPatch['removeLabels'] as string[]).map(String));
    if (addLabels.length > 0 || removeLabels.length > 0) {
      await this.authorize('connector.gmail.modifyMessage', { id, addLabels, removeLabels });
    }
    const updated = await this.client.modifyMessage(id, { addLabelIds: addLabels, removeLabelIds: removeLabels }, signal);
    await this.ensureLabels(signal);
    const record = mapGmailMessage(updated, this.labelNames);
    if (patch.title !== undefined || patch.description !== undefined) {
      throw new ConnectorError(
        'gmail messages are immutable (RFC 2822); send a new message instead',
        'CONNECTOR_VALIDATION',
        'gmail',
        { immutableFields: ['title', 'description'] },
      );
    }
    await this.fireRecordChange(record, 'updated');
    return record;
  }
  /** deleteRecord = trash (policy gated; Gmail soft-delete). */
  async deleteRecord(kind: RecordKind, id: string, signal?: AbortSignal): Promise<void> {
    this.requireActive();
    this.assertKind(kind);
    await this.authorize('connector.gmail.trashMessage', { id, softDelete: true });
    const trashed = await this.client.trashMessage(id, signal);
    const record = mapGmailMessage(trashed, this.labelNames);
    await this.fireRecordChange({ ...record, deletedAt: this.clock.now() }, 'deleted');
  }

  /* ---------------- Gmail-specific surface ---------------- */

  /** List labels (cached; system + user). */
  async listLabels(signal?: AbortSignal): Promise<GmailLabel[]> {
    await this.ensureLabels(signal, true);
    return [...this.labelNames.entries()].map(([id, name]) => ({
      id,
      name,
      type: id === id.toUpperCase() && id.includes('_') === false && /^[A-Z]+$/.test(id) ? 'system' : 'user',
    }));
  }

  /** Get one label by id or name. */
  async getLabel(idOrName: string, signal?: AbortSignal): Promise<GmailLabel | null> {
    await this.ensureLabels(signal);
    const byName = [...this.labelNames.entries()].find(([, name]) => name === idOrName);
    const id = this.labelNames.has(idOrName) ? idOrName : byName?.[0];
    if (id === undefined) return null;
    return this.client.getLabel(id, signal);
  }

  /** List threads (summaries). */
  async listThreads(opts: { q?: string; maxResults?: number; pageToken?: string | null } = {}, signal?: AbortSignal): Promise<{ threads: GmailThread[]; nextPageToken: string | null }> {
    this.requireActive();
    return this.client.listThreads({ ...opts, labelIds: this.config.labelIds }, signal);
  }

  /** Get one thread. */
  async getThread(id: string, signal?: AbortSignal): Promise<GmailThread | null> {
    this.requireActive();
    return this.client.getThread(id, signal);
  }

  /** Fetch one message's parsed email (headers/bodies/attachments metadata). */
  async getParsedEmail(id: string, signal?: AbortSignal): Promise<ParsedEmail | null> {
    this.requireActive();
    const message = await this.client.getMessage(id, 'full', signal);
    return message === null ? null : parsedEmailOf(message);
  }

  /** Whether watch() push registered (false = polling fallback). */
  get isWatchActive(): boolean {
    return this.watchActive;
  }

  /** Explicit send (used by createRecord and direct callers). */
  async sendEmail(input: SendEmailInput, signal?: AbortSignal): Promise<NormalizedRecord> {
    return this.createRecord(
      {
        kind: 'note',
        title: input.subject,
        description: input.text,
        status: null,
        priority: 'none',
        assignees: input.to.map((email) => ({ platformUserId: email, displayName: null, email })),
        labels: [],
        parentId: input.threadId ?? null,
        timing: null,
        fields: { cc: input.cc, html: input.html, threadId: input.threadId ?? null, inReplyTo: input.inReplyTo ?? null, attachments: input.attachments },
      },
      signal,
    );
  }

  /* ---------------- lifecycle + sync ---------------- */

  /** Probe: profile fetch (also seeds the initial historyId cursor). */
  protected async probe(signal?: AbortSignal): Promise<void> {
    const profile = await this.client.getProfile(signal);
    if (this.config.watchTopic !== undefined && this.config.watchTopic.length > 0) {
      const watch = await this.client.watch({ topicName: this.config.watchTopic, labelIds: this.config.labelIds }, signal);
      this.watchActive = watch !== null;
    } else {
      this.watchActive = false;
    }
    if ((await this.tracker.current()) === null) {
      await this.tracker.advance(profile.historyId, this.clock.now(), true);
    }
  }

  /**
   * Incremental sync via the history feed: messagesAdded → created,
   * labelsAdded/Removed → updated, messagesDeleted → deleted. 404-style
   * expiry (empty history + stale start id) triggers a re-seed from the
   * latest historyId without event loss (full resync is the caller's call).
   */
  protected async runSync(signal?: AbortSignal): Promise<string | null> {
    const current = (await this.tracker.current()) ?? '0';
    const page = await this.client.listHistory({ startHistoryId: current }, signal);
    await this.ensureLabels(signal);
    const latest = page.historyId !== '0' ? page.historyId : current;
    if (page.history.length === 0) {
      return latest !== current ? latest : null;
    }
    for (const record of page.history) {
      for (const added of record.messagesAdded ?? []) {
        const full = await this.client.getMessage(added.message.id, 'full', signal);
        if (full !== null) {
          await this.fireRecordChange(mapGmailMessage(full, this.labelNames), 'created');
        }
      }
      for (const removed of record.messagesDeleted ?? []) {
        const stub = stubRecord(removed.message.id, removed.message.threadId, this.metadata.platformId);
        await this.fireRecordChange(stub, 'deleted');
      }
      for (const la of record.labelsAdded ?? []) {
        const full = await this.client.getMessage(la.message.id, 'full', signal);
        if (full !== null) {
          await this.fireRecordChange(mapGmailMessage(full, this.labelNames), 'updated');
        }
      }
      for (const lr of record.labelsRemoved ?? []) {
        const full = await this.client.getMessage(lr.message.id, 'full', signal);
        if (full !== null) {
          await this.fireRecordChange(mapGmailMessage(full, this.labelNames), 'updated');
        }
      }
    }
    return latest;
  }

  /** Load the label id→name table once (or forced). */
  private async ensureLabels(signal?: AbortSignal, force = false): Promise<void> {
    if (this.labelsLoaded && !force) return;
    const labels = await this.client.listLabels(signal);
    this.labelNames = new Map(labels.map((l) => [l.id, l.name]));
    this.labelsLoaded = true;
  }

  /** Record envelope for a just-sent message (no fetch round-trip needed). */
  private sentRecord(id: string, threadId: string, to: string[], subject: string, text: string): NormalizedRecord {
    const at = this.clock.now();
    const record = NormalizedRecordSchema.parse({
      id,
      platform: this.metadata.platformId,
      kind: 'note',
      title: subject,
      description: text,
      status: 'open',
      priority: 'none',
      assignees: to.map((email) => ({ platformUserId: email, displayName: null, email })),
      reporter: { platformUserId: this.config.emailAddress, displayName: null, email: this.config.emailAddress },
      labels: ['sent'],
      parentId: threadId,
      url: null,
      attachments: [],
      timing: null,
      createdAt: at,
      updatedAt: at,
      deletedAt: null,
      version: 1,
      fields: {
        threadId,
        snippet: text.slice(0, 120),
        labelIds: ['SENT'],
        from: this.config.emailAddress,
        to,
        cc: [],
        html: null,
        unread: false,
        historyId: '0',
        messageIdHeader: null,
        inReplyTo: null,
      },
    });
    return record;
  }

  /** Reject non-note kinds with the typed validation error. */
  private assertKind(kind: RecordKind): void {
    if (kind !== 'note') {
      throw new ConnectorValidationError(
        `gmail serves only 'note' records (requested '${kind}')`,
        'gmail',
        [{ path: 'kind', message: `expected one of ${GMAIL_KINDS.join(', ')}` }],
      );
    }
  }
}

/* ------------------------------------------------------------------ */
/* OAuth2 helpers (PKCE user-consent wiring for the registry)           */
/* ------------------------------------------------------------------ */

/** Standard Gmail personal scopes. */
export const GMAIL_SCOPES: readonly string[] = [
  'https://mail.google.com/',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/gmail.labels',
];

/** Build the OAuth2+PKCE flow for Gmail (authorization endpoint Google's). */
export function gmailOAuthFlow(config: {
  clientId: string;
  redirectUri: string;
  scopes?: readonly string[];
  prompt: (url: string) => void;
  http: OAuthHttpClient;
  now?: () => number;
}): OAuth2PkceFlow {
  const provider: OAuth2ProviderConfig = {
    platformId: 'gmail',
    clientId: config.clientId,
    authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenEndpoint: 'https://oauth2.googleapis.com/token',
    redirectUri: config.redirectUri,
    scopes: config.scopes ?? GMAIL_SCOPES,
    extraAuthParams: {
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
    },
  };
  return new OAuth2PkceFlow(
    provider,
    ({ url }) => config.prompt(url),
    config.now ?? Date.now,
  );
}

/* ------------------------------------------------------------------ */
/* Small utilities                                                     */
/* ------------------------------------------------------------------ */

/** Extract emails from actor lists. */
function emailsOfActors(actors: readonly { email: string | null; platformUserId: string }[]): string[] {
  return actors
    .map((a) => a.email ?? (a.platformUserId.includes('@') ? a.platformUserId : null))
    .filter((e): e is string => e !== null);
}

/** Deserialize attachment inputs (base64 content) from createRecord fields. */
function attachmentsFromInput(raw: unknown): OutgoingAttachment[] {
  if (!Array.isArray(raw)) return [];
  const out: OutgoingAttachment[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== 'object') continue;
    const a = item as Record<string, unknown>;
    const filename = typeof a['filename'] === 'string' ? a['filename'] : 'attachment.bin';
    const mimeType = typeof a['mimeType'] === 'string' ? a['mimeType'] : 'application/octet-stream';
    let content: Uint8Array;
    if (typeof a['contentBase64'] === 'string') {
      try {
        content = fromBase64(a['contentBase64']);
      } catch {
        content = new TextEncoder().encode('');
      }
    } else if (a['content'] instanceof Uint8Array) {
      content = a['content'];
    } else {
      continue;
    }
    out.push({ filename, mimeType, content });
  }
  return out;
}

/** Minimal tombstone record for deletions surfaced by history sync. */
function stubRecord(id: string, threadId: string, platform: string): NormalizedRecord {
  const at = 0;
  return NormalizedRecordSchema.parse({
    id,
    platform,
    kind: 'note',
    title: '',
    description: '',
    status: null,
    priority: 'none',
    assignees: [],
    reporter: null,
    labels: [],
    parentId: threadId,
    url: null,
    attachments: [],
    timing: null,
    createdAt: at,
    updatedAt: at,
    deletedAt: at,
    version: 1,
    fields: { threadId, deleted: true },
  });
}

