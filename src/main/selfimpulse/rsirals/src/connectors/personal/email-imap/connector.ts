/**
 * email-imap personal connector: generic IMAP/SMTP mail accounts surfaced as
 * the core DataConnector port. Reads: mailbox listing with UID-window
 * pagination, full message fetch with the shared MIME engine. Writes: SMTP
 * send (STARTTLS + AUTH PLAIN/LOGIN, UTF-8 + attachments) with APPEND-to-Sent
 * filing, STORE-based mark read/unread, policy-gated \Deleted (+EXPUNGE).
 * Sync: UIDVALIDITY/UIDNEXT change detection through mailbox-sync, driven by
 * the base polling loop or a real IMAP IDLE push loop when configured.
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
import { ConnectorValidationError } from '../../core/errors/index.js';
import { ImapClient, type ImapIdleEvent } from './imap-client.js';
import { SmtpClient } from './smtp.js';
import { buildRfc2822, type OutgoingAttachment } from '../gmail/rfc2822.js';
import {
  applyDiff,
  decodeSyncState,
  diffMailbox,
  encodeSyncState,
  fetchMessages,
  fetchedMailToRecord,
  initialSyncState,
  isCold,
  type MailboxSyncState,
} from './mailbox-sync.js';

/** Record kinds served by this connector. */
export const EMAIL_IMAP_KINDS: readonly RecordKind[] = ['note'];

/** email-imap connector config (validated from ctx.config). */
export interface EmailImapConnectorConfig {
  imap: { host: string; port: number; tls: boolean; startTls?: boolean };
  smtp: { host: string; port: number; tls: boolean; startTls?: boolean; user?: string; password?: string; authMethod?: 'plain' | 'login' };
  user: string;
  /** IMAP password (LOGIN) — omit when authMechanism is xoauth2. */
  password?: string;
  /** OAuth2 access token as the IMAP/SMTP credential (token from ctx.auth). */
  authMechanism?: 'login' | 'xoauth2';
  /** Mailbox served by the record surface (default INBOX). */
  mailbox: string;
  /** Mailbox where sent mail is filed via APPEND (default 'Sent'; '' disables). */
  sentMailbox: string;
  /** Drive sync with a real IDLE push loop instead of interval polling. */
  useIdle: boolean;
  /** IDLE session timeout before re-entering (ms, default 29 min per RFC 2177). */
  idleTimeoutMs: number;
}

/** Connector options (clients injectable for tests). */
export interface EmailImapConnectorOptions extends DataConnectorBaseOptions {
  imap?: ImapClient;
  smtp?: SmtpClient;
}

/** Default config values. */
const DEFAULT_IMAP_PORT = 143;
const DEFAULT_IMAPS_PORT = 993;
const DEFAULT_SMTP_PORT = 587;
const DEFAULT_SMTPS_PORT = 465;

/** Parse + validate the email-imap config record. */
export function parseEmailImapConfig(config: Record<string, unknown>): EmailImapConnectorConfig {
  const imapRaw = (config['imap'] ?? config) as Record<string, unknown>;
  const smtpRaw = (config['smtp'] ?? {}) as Record<string, unknown>;
  const host = String(imapRaw['host'] ?? config['host'] ?? '');
  if (host.length === 0) {
    throw new ConnectorValidationError('email-imap config requires imap.host', 'email-imap', [
      { path: 'imap.host', message: 'IMAP host required' },
    ]);
  }
  const user = String(imapRaw['user'] ?? config['user'] ?? '');
  if (user.length === 0) {
    throw new ConnectorValidationError('email-imap config requires the account user', 'email-imap', [
      { path: 'user', message: 'account user required' },
    ]);
  }
  const password = typeof config['password'] === 'string' ? config['password'] : undefined;
  const authMechanism = config['authMechanism'] === 'xoauth2' ? 'xoauth2' : 'login';
  if (authMechanism === 'login' && (password === undefined || password.length === 0)) {
    throw new ConnectorValidationError('email-imap LOGIN auth requires config.password', 'email-imap', [
      { path: 'password', message: 'password required for LOGIN (or set authMechanism: xoauth2)' },
    ]);
  }
  const imapTls = imapRaw['tls'] === true || config['tls'] === true;
  const smtpTls = smtpRaw['tls'] === true;
  const smtpHost = String(smtpRaw['host'] ?? host);
  return {
    imap: {
      host,
      port: Number(imapRaw['port'] ?? (imapTls ? DEFAULT_IMAPS_PORT : DEFAULT_IMAP_PORT)) || (imapTls ? DEFAULT_IMAPS_PORT : DEFAULT_IMAP_PORT),
      tls: imapTls,
      startTls: imapRaw['startTls'] === true,
    },
    smtp: {
      host: smtpHost,
      port: Number(smtpRaw['port'] ?? (smtpTls ? DEFAULT_SMTPS_PORT : DEFAULT_SMTP_PORT)) || DEFAULT_SMTP_PORT,
      tls: smtpTls,
      startTls: smtpRaw['startTls'] !== false,
      user: typeof smtpRaw['user'] === 'string' ? smtpRaw['user'] : undefined,
      password: typeof smtpRaw['password'] === 'string' ? smtpRaw['password'] : password,
      authMethod: smtpRaw['authMethod'] === 'login' ? 'login' : 'plain',
    },
    user,
    password,
    authMechanism,
    mailbox: typeof config['mailbox'] === 'string' && config['mailbox'].length > 0 ? config['mailbox'] : 'INBOX',
    sentMailbox: typeof config['sentMailbox'] === 'string' ? config['sentMailbox'] : 'Sent',
    useIdle: config['useIdle'] === true,
    idleTimeoutMs: typeof config['idleTimeoutMs'] === 'number' && config['idleTimeoutMs'] > 0 ? config['idleTimeoutMs'] : 29 * 60_000,
  };
}

/** Capabilities: a read/write mail platform surfaced as records. */
export function emailImapCapabilities(): ConnectorCapabilities {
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
    maxMessageLength: 50_000_000,
    maxAttachments: 25,
    maxFileSizeBytes: 25 * 1024 * 1024,
  };
}

/**
 * EmailImapConnector — the personal generic-mail DataConnector.
 */
export class EmailImapConnector extends BaseDataConnector implements DataConnector {
  readonly capabilities = emailImapCapabilities();
  readonly metadata: ConnectorMetadata = {
    platformId: 'email-imap',
    displayName: 'Email (IMAP/SMTP)',
    description: 'Generic personal email: IMAP fetch/search/IDLE sync, SMTP send with attachments, UIDVALIDITY-stable cursors',
    mode: 'personal',
    version: '1.0.0',
    authKinds: ['static', 'oauth2-pkce'],
    features: ['imap4rev1', 'smtp', 'starttls', 'auth-plain-login', 'idle-push', 'append-to-sent', 'uidvalidity-cursors'],
    docsUrl: 'https://www.rfc-editor.org/rfc/rfc3501',
  };

  readonly config: EmailImapConnectorConfig;
  private readonly imap: ImapClient;
  private readonly smtp: SmtpClient;
  private idleLoop: Promise<void> | null = null;
  private idleAbort: AbortController | null = null;

  constructor(ctx: ConnectorContext, opts: EmailImapConnectorOptions = {}) {
    super(ctx, 'email-imap', { ...dataOptionsFromConfig(ctx.config), ...opts });
    this.config = parseEmailImapConfig(ctx.config);
    const password = this.config.password ?? '';
    this.imap = opts.imap ?? new ImapClient({
      host: this.config.imap.host,
      port: this.config.imap.port,
      tls: this.config.imap.tls,
      startTls: this.config.imap.startTls,
      user: this.config.user,
      password,
      authMechanism: this.config.authMechanism,
      now: () => this.clock.now(),
    });
    this.smtp = opts.smtp ?? new SmtpClient({
      host: this.config.smtp.host,
      port: this.config.smtp.port,
      tls: this.config.smtp.tls,
      startTls: this.config.smtp.startTls,
      user: this.config.smtp.user ?? this.config.user,
      password: this.config.smtp.password ?? password,
      authMethod: this.config.smtp.authMethod,
    });
  }

  /* ---------------- DataConnector: reads ---------------- */

  /** List messages by UID window (cursor = last listed UID). */
  async listRecords(query: RecordQuery, signal?: AbortSignal): Promise<RecordPage> {
    this.requireActive();
    const kinds = query.kinds.length > 0 ? query.kinds : (['note'] as RecordKind[]);
    if (kinds.some((k) => k !== 'note')) {
      throw new ConnectorValidationError(`email-imap serves only 'note' records`, 'email-imap', [
        { path: 'kinds', message: `expected ${EMAIL_IMAP_KINDS.join(', ')}` },
      ]);
    }
    const all = await this.imap.select(this.config.mailbox, signal).then(() => this.imap.uidSearch('ALL', signal));
    const cursorUid = query.cursor !== null ? Number(query.cursor) : 0;
    const window = all.filter((uid) => uid > (Number.isFinite(cursorUid) ? cursorUid : 0)).slice(0, query.limit);
    if (window.length === 0) {
      return { records: [], cursor: null, hasMore: false };
    }
    const mails = await fetchMessages(this.imap, window, signal);
    const records = mails.map((m) => fetchedMailToRecord(m, this.metadata.platformId));
    const lastUid = window[window.length - 1]!;
    return {
      records,
      cursor: String(lastUid),
      hasMore: all.some((uid) => uid > lastUid),
    };
  }

  /** Fetch one message by its record id (`uid/<uid>`). */
  async getRecord(kind: RecordKind, id: string, signal?: AbortSignal): Promise<NormalizedRecord | null> {
    this.requireActive();
    this.assertKind(kind);
    const uid = uidOfRecordId(id);
    if (uid === null) return null;
    await this.imap.select(this.config.mailbox, signal);
    const mails = await fetchMessages(this.imap, [uid], signal);
    if (mails.length === 0) return null;
    return fetchedMailToRecord(mails[0]!, this.metadata.platformId);
  }

  /* ---------------- DataConnector: writes ---------------- */

  /**
   * createRecord(kind 'note') = send an email over SMTP (policy gated), then
   * file it to the configured Sent mailbox via IMAP APPEND.
   */
  async createRecord(input: CreateRecordInput, signal?: AbortSignal): Promise<NormalizedRecord> {
    this.requireActive();
    this.assertKind(input.kind);
    const to = input.assignees.map((a) => a.email ?? a.platformUserId).filter((e) => e.includes('@'));
    if (to.length === 0) {
      throw new ConnectorValidationError('email-imap createRecord requires recipient emails in assignees', 'email-imap', [
        { path: 'assignees', message: 'at least one recipient email required' },
      ]);
    }
    const fields = (input.fields ?? {}) as Record<string, unknown>;
    const attachments = attachmentsFromInput(fields['attachments']);
    const cc = Array.isArray(fields['cc']) ? (fields['cc'] as unknown[]).map(String) : undefined;
    const html = typeof fields['html'] === 'string' ? (fields['html'] as string) : undefined;
    await this.authorize('connector.emailImap.sendMessage', {
      from: this.config.user,
      to,
      subject: input.title.slice(0, 200),
      attachments: attachments.length,
      bytes: attachments.reduce((n, a) => n + a.content.length, 0),
      appendToSent: this.config.sentMailbox.length > 0,
    });
    await this.ensureSmtpConnected(signal);
    const sent = await this.smtp.sendMail({
      from: this.config.user,
      to,
      cc,
      subject: input.title,
      text: input.description,
      html,
      attachments,
      inReplyTo: typeof fields['inReplyTo'] === 'string' ? (fields['inReplyTo'] as string) : null,
      at: this.clock.now(),
    });
    await this.appendSentRecord(sent.messageId, sent.recipients, input.title, input.description, signal);
    const record = this.sentRecord(sent.messageId, to, input.title, input.description);
    await this.fireRecordChange(record, 'created');
    return record;
  }

  /**
   * updateRecord — fieldPatch: { unread?: boolean, flagged?: boolean } mapped
   * onto STORE ±FLAGS.SILENT (\Seen / \Flagged). Policy gated.
   */
  async updateRecord(kind: RecordKind, id: string, patch: RecordPatch, signal?: AbortSignal): Promise<NormalizedRecord> {
    this.requireActive();
    this.assertKind(kind);
    const uid = uidOfRecordId(id);
    if (uid === null) {
      throw new ConnectorValidationError(`unrecognized email-imap record id '${id}'`, 'email-imap', [
        { path: 'id', message: 'expected uid/<n>' },
      ]);
    }
    const fp = patch.fieldPatch ?? {};
    const actions: Array<{ action: string; flags: string[] }> = [];
    if (fp['unread'] === true) actions.push({ action: '+FLAGS.SILENT', flags: ['\\Seen'] });
    if (fp['unread'] === false) actions.push({ action: '-FLAGS.SILENT', flags: ['\\Seen'] });
    if (fp['flagged'] === true) actions.push({ action: '+FLAGS.SILENT', flags: ['\\Flagged'] });
    if (fp['flagged'] === false) actions.push({ action: '-FLAGS.SILENT', flags: ['\\Flagged'] });
    if (actions.length === 0 && patch.title === undefined && patch.description === undefined) {
      // no-op patch: still returns the current record
      return (await this.getRecord(kind, id, signal))!;
    }
    if (patch.title !== undefined || patch.description !== undefined) {
      throw new ConnectorValidationError('email messages are immutable (RFC 2822); send a new message instead', 'email-imap', [
        { path: 'title', message: 'immutable — use createRecord' },
      ]);
    }
    await this.authorize('connector.emailImap.storeFlags', { id, actions: actions.map((a) => `${a.action} ${a.flags.join(' ')}`) });
    await this.imap.select(this.config.mailbox, signal);
    for (const { action, flags } of actions) {
      await this.imap.uidStore([uid], action, flags, signal);
    }
    const updated = await this.getRecord(kind, id, signal);
    if (updated !== null) {
      await this.fireRecordChange(updated, 'updated');
      return updated;
    }
    throw new ConnectorValidationError(`email-imap record '${id}' vanished during update`, 'email-imap', [
      { path: 'id', message: 'message expunged concurrently' },
    ]);
  }

  /**
   * deleteRecord — policy-gated \Deleted flag (recoverable until EXPUNGE).
   * Use hardDeleteRecord for permanent removal.
   */
  async deleteRecord(kind: RecordKind, id: string, signal?: AbortSignal): Promise<void> {
    this.requireActive();
    this.assertKind(kind);
    const uid = uidOfRecordId(id);
    if (uid === null) {
      throw new ConnectorValidationError(`unrecognized email-imap record id '${id}'`, 'email-imap', [
        { path: 'id', message: 'expected uid/<n>' },
      ]);
    }
    await this.authorize('connector.emailImap.deleteMessage', { id, uid, hard: false, mapping: 'STORE \\Deleted (recoverable until EXPUNGE)' });
    await this.imap.select(this.config.mailbox, signal);
    await this.imap.uidStore([uid], '+FLAGS.SILENT', ['\\Deleted'], signal);
    await this.fireRecordChange({ ...this.tombstone(uid), deletedAt: this.clock.now() }, 'deleted');
  }

  /**
   * Permanent removal: STORE \\Deleted + EXPUNGE (policy gated, audited as
   * a hard delete — the only unrecoverable action on this connector).
   */
  async hardDeleteRecord(id: string, signal?: AbortSignal): Promise<void> {
    this.requireActive();
    const uid = uidOfRecordId(id);
    if (uid === null) {
      throw new ConnectorValidationError(`unrecognized email-imap record id '${id}'`, 'email-imap', [
        { path: 'id', message: 'expected uid/<n>' },
      ]);
    }
    await this.authorize('connector.emailImap.deleteMessage', { id, uid, hard: true, mapping: 'STORE \\Deleted + EXPUNGE (permanent)' });
    await this.imap.select(this.config.mailbox, signal);
    await this.imap.uidStore([uid], '+FLAGS.SILENT', ['\\Deleted'], signal);
    await this.imap.expunge(signal);
    await this.fireRecordChange({ ...this.tombstone(uid), deletedAt: this.clock.now() }, 'deleted');
  }

  /* ---------------- email-specific surface ---------------- */

  /** List mailboxes on the account (channel enumeration analog). */
  async listMailboxes(signal?: AbortSignal): Promise<Array<{ name: string; delimiter: string; flags: string[]; hasChildren: boolean }>> {
    this.requireActive();
    return this.imap.listMailboxes('*', signal);
  }

  /** Enter one IDLE session and resolve with the pushed events (tests + push consumers). */
  async idleOnce(onEvent: (event: ImapIdleEvent) => void = () => undefined, opts: { timeoutMs?: number } = {}): Promise<ImapIdleEvent[]> {
    this.requireActive();
    return this.imap.idle(onEvent, { timeoutMs: opts.timeoutMs });
  }

  /** Whether the IDLE push loop is running. */
  get idleLoopRunning(): boolean {
    return this.idleLoop !== null;
  }

  /* ---------------- lifecycle + sync ---------------- */

  /** Connect: IMAP login + mailbox select, SMTP connect, then the sync loop. */
  async connect(signal?: AbortSignal): Promise<void> {
    if (this.sm.current === 'disconnected') {
      this.sm.beginConnect();
      await this.probe(signal);
      this.sm.markConnected();
      await this.bridge.recordLifecycle('connect', { instanceId: this.id });
    }
    if (this.config.useIdle) {
      this.startIdleLoop(signal);
    } else {
      this.startSyncLoop();
    }
  }

  /** Disconnect: stop loops, close both sockets. */
  async disconnect(reason = 'user-request'): Promise<void> {
    this.stopIdleLoop();
    await super.disconnect(reason);
    await this.imap.logout();
    await this.smtp.quit();
  }

  /** Probe: connect IMAP + NOOP + select the primary mailbox. */
  protected async probe(signal?: AbortSignal): Promise<void> {
    if (!this.imap.connected) {
      await this.imap.connect(signal);
    }
    await this.imap.noop(signal);
    await this.imap.select(this.config.mailbox, signal);
  }

  /** Release resources (base disconnect path). */
  protected async closeResources(reason: string): Promise<void> {
    void reason;
    await this.imap.logout();
    await this.smtp.quit();
  }

  /**
   * Incremental sync: diff the mailbox against the persisted state
   * (UIDVALIDITY/UIDNEXT aware), fetch + emit new mail, emit expunges, emit
   * flag changes; the advanced cursor is the encoded next state.
   */
  protected async runSync(signal?: AbortSignal): Promise<string | null> {
    const raw = await this.tracker.current();
    const state = raw !== null ? decodeSyncState(raw) : null;
    const base: MailboxSyncState = state !== null && state.mailbox === this.config.mailbox ? state : initialSyncState(this.config.mailbox);
    if (!this.imap.connected) {
      await this.imap.connect(signal);
    }
    const diff = await diffMailbox(this.imap, base, signal);
    if (diff.reset && !isCold(base)) {
      // UIDVALIDITY flip: everything previously known is void — surface the
      // full current mailbox as fresh records (full resync semantics).
      const mails = await fetchMessages(this.imap, diff.newUids, signal);
      for (const mail of mails) {
        await this.fireRecordChange(fetchedMailToRecord(mail, this.metadata.platformId), 'created');
      }
      return encodeSyncState(applyDiff(base, diff));
    }
    const newWindow = diff.newUids.slice(0, 100);
    if (newWindow.length > 0) {
      const mails = await fetchMessages(this.imap, newWindow, signal);
      for (const mail of mails) {
        await this.fireRecordChange(fetchedMailToRecord(mail, this.metadata.platformId), 'created');
      }
    }
    for (const uid of diff.expungedUids) {
      await this.fireRecordChange({ ...this.tombstone(uid), deletedAt: this.clock.now() }, 'deleted');
    }
    if (diff.flagChanges.length > 0) {
      const mails = await fetchMessages(this.imap, diff.flagChanges.map((c) => c.uid), signal);
      for (const mail of mails) {
        await this.fireRecordChange(fetchedMailToRecord(mail, this.metadata.platformId), 'updated');
      }
    }
    return encodeSyncState(applyDiff(base, diff));
  }

  /* ---------------- internals ---------------- */

  /** Start the IDLE push loop (wake → one incremental sync). */
  private startIdleLoop(signal?: AbortSignal): void {
    if (this.idleLoop !== null) return;
    this.idleAbort = new AbortController();
    signal?.addEventListener('abort', () => this.idleAbort?.abort(), { once: true });
    const idleSignal = this.idleAbort.signal;
    const loop = async (): Promise<void> => {
      while (idleSignal.aborted !== true && this.sm.isActive) {
        try {
          await this.imap.idleLoop(
            async (events) => {
              void events;
              await this.syncOnce(idleSignal);
            },
            { idleTimeoutMs: this.config.idleTimeoutMs, signal: idleSignal },
          );
        } catch {
          // push loop errors degrade to the interval fallback below
          await this.clock.sleep(this.syncIntervalFallbackMs, idleSignal).catch(() => undefined);
          if (this.sm.isActive && !idleSignal.aborted) {
            await this.syncOnce(idleSignal).catch(() => undefined);
          }
        }
      }
    };
    this.idleLoop = loop().finally(() => {
      this.idleLoop = null;
    });
  }

  /** Stop the IDLE push loop. */
  private stopIdleLoop(): void {
    this.idleAbort?.abort();
    this.idleAbort = null;
  }

  /** Fallback poll interval for degraded IDLE (default 5 min). */
  private get syncIntervalFallbackMs(): number {
    return 5 * 60_000;
  }

  /** Ensure the SMTP session is up (lazy — reads may never need it). */
  private async ensureSmtpConnected(signal?: AbortSignal): Promise<void> {
    if (!this.smtp.connected) {
      await this.smtp.connect(signal);
    }
  }

  /** APPEND the sent message to the Sent mailbox (best-effort, audited). */
  private async appendSentRecord(messageId: string, recipients: readonly string[], subject: string, text: string, signal?: AbortSignal): Promise<void> {
    if (this.config.sentMailbox.length === 0) return;
    const built = buildRfc2822({
      from: this.config.user,
      to: [...recipients],
      subject,
      text,
      messageId,
      at: this.clock.now(),
    });
    try {
      await this.imap.append(this.config.sentMailbox, new TextEncoder().encode(built.raw), ['\\Seen'], signal);
    } catch {
      // filing to Sent is best-effort: delivery already succeeded over SMTP
    }
  }

  /** Record envelope for a just-sent message. */
  private sentRecord(messageId: string, to: readonly string[], subject: string, text: string): NormalizedRecord {
    const at = this.clock.now();
    return {
      id: `sent/${messageId}`,
      platform: this.metadata.platformId,
      kind: 'note',
      title: subject,
      description: text,
      status: 'done',
      priority: 'none',
      assignees: to.map((email) => ({ platformUserId: email, displayName: null, email })),
      reporter: { platformUserId: this.config.user, displayName: null, email: this.config.user },
      labels: ['sent'],
      parentId: null,
      url: null,
      attachments: [],
      timing: null,
      createdAt: at,
      updatedAt: at,
      deletedAt: null,
      version: 1,
      fields: { messageId, to: [...to], sent: true },
    };
  }

  /** Tombstone record for expunged/deleted messages. */
  private tombstone(uid: number): NormalizedRecord {
    const at = 0;
    return {
      id: `uid/${uid}`,
      platform: this.metadata.platformId,
      kind: 'note',
      title: '',
      description: '',
      status: null,
      priority: 'none',
      assignees: [],
      reporter: null,
      labels: ['deleted'],
      parentId: null,
      url: null,
      attachments: [],
      timing: null,
      createdAt: at,
      updatedAt: at,
      deletedAt: at,
      version: 1,
      fields: { uid, deleted: true },
    };
  }

  /** Reject non-note kinds. */
  private assertKind(kind: RecordKind): void {
    if (kind !== 'note') {
      throw new ConnectorValidationError(
        `email-imap serves only 'note' records (requested '${kind}')`,
        'email-imap',
        [{ path: 'kind', message: `expected one of ${EMAIL_IMAP_KINDS.join(', ')}` }],
      );
    }
  }
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

/** Parse `uid/<n>` record ids into the numeric UID. */
export function uidOfRecordId(id: string): number | null {
  const m = /^(?:uid\/)?(\d+)$/.exec(id);
  if (m === null) return null;
  const uid = Number(m[1]);
  return Number.isFinite(uid) ? uid : null;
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
        content = Buffer.from(a['contentBase64'], 'base64');
      } catch {
        continue;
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
