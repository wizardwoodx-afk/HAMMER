/**
 * Outlook Mail operations (enterprise msgraph): list/search with advanced
 * query headers ($search + $count require ConsistencyLevel: eventual), send
 * in JSON and MIME (RFC 5322 raw base64) modes, folder management, and
 * per-user delegation (OBO) — mailbox ops run as the delegated user while
 * app-only tenant-level reads use the client-credentials token.
 */
import type { GraphApiClient } from './graph-client.js';
import type { OnBehalfOfUser } from '../../core/ports.js';
import type { NormalizedMessage } from '../../core/schemas/message.js';
import { NormalizedMessageSchema } from '../../core/schemas/message.js';
import { GraphMailFolderSchema, GraphMailMessageSchema, parseGraphPayload } from './schemas.js';
import type { GraphMailFolder, GraphMailMessage } from './schemas.js';
import { toBase64 } from '../../../core/utils/index.js';

/** Mailbox selector: 'me' (delegated) or a specific user principal. */
export type MailboxRef = { user: string };

/** Input for listMessages. */
export interface MailListInput {
  mailbox: MailboxRef;
  /** 'Inbox' | 'SentItems' | well-known name or folder id. */
  folder?: string;
  /** $search (KQL, e.g. `"from:user@x" "hasAttachments:true"`). */
  search?: string | null;
  /** $filter (OData, e.g. `isRead eq false`). */
  filter?: string | null;
  top?: number;
  cursor?: string | null;
}

/** One page of listed mail. */
export interface MailPage {
  messages: GraphMailMessage[];
  cursor: string | null;
  hasMore: boolean;
}

/** Input for sending mail. */
export interface MailSendInput {
  mailbox: MailboxRef;
  to: Array<{ email: string; name?: string }>;
  cc?: Array<{ email: string; name?: string }>;
  subject: string;
  /** Markdown body → HTML on the wire. */
  body: string;
  /** Send raw MIME instead of JSON (RFC 5322 base64, content-type text/plain). */
  mime?: string | null;
  saveToSentItems?: boolean;
  /** User assertion for OBO sends (mailbox 'me'). */
  delegatedUser?: OnBehalfOfUser;
}

/** MailOps — Outlook REST surface over the Graph client. */
export class MailOps {
  constructor(private readonly graph: GraphApiClient) {}

  private userPath(mailbox: MailboxRef): string {
    return mailbox.user === 'me' ? '/me' : `/users/${encodeURIComponent(mailbox.user)}`;
  }

  /** List/search messages. $search forces ConsistencyLevel= eventual + $count. */
  async listMessages(input: MailListInput, signal?: AbortSignal): Promise<MailPage> {
    const folder = input.folder ?? 'Inbox';
    const useSearch = input.search !== null && input.search !== undefined;
    const query: Record<string, string | number | boolean | undefined> = {
      $top: input.top ?? 25,
      $select: 'id,subject,bodyPreview,body,from,sender,toRecipients,ccRecipients,receivedDateTime,sentDateTime,hasAttachments,isRead,parentFolderId,webLink',
      $orderby: 'receivedDateTime desc',
    };
    if (useSearch) query['$search'] = `"${(input.search ?? '').replaceAll('"', '')}"`;
    if (input.filter !== null && input.filter !== undefined) query['$filter'] = input.filter;
    if (input.cursor !== null && input.cursor !== undefined) query['$skiptoken'] = input.cursor;
    const raw = await this.graph.get<{ value: unknown[]; '@odata.nextLink'?: string | null }>(
      `${this.userPath(input.mailbox)}/mailFolders/${encodeURIComponent(folder)}/messages`,
      {
        query,
        // Advanced queries ($search/$count/$orderby on complex fields) REQUIRE
        // the eventual consistency header — Graph rejects them otherwise.
        consistencyLevel: useSearch ? 'eventual' : undefined,
        signal,
      },
    );
    return {
      messages: (raw.value ?? []).map((m) => parseGraphPayload(GraphMailMessageSchema, m, 'mail message')),
      cursor: this.skipToken(raw['@odata.nextLink'] ?? null),
      hasMore: raw['@odata.nextLink'] !== null && raw['@odata.nextLink'] !== undefined,
    };
  }

  /** Get one message (fetch-back, attachments upstream). */
  async getMessage(mailbox: MailboxRef, id: string, signal?: AbortSignal): Promise<GraphMailMessage> {
    const raw = await this.graph.get<unknown>(`${this.userPath(mailbox)}/messages/${encodeURIComponent(id)}`, { signal });
    return parseGraphPayload(GraphMailMessageSchema, raw, 'mail message');
  }

  /** Get raw MIME ($value). */
  async getMime(mailbox: MailboxRef, id: string, signal?: AbortSignal): Promise<string> {
    const raw = await this.graph.get<{ value: string }>(`${this.userPath(mailbox)}/messages/${encodeURIComponent(id)}/$value`, { signal });
    return raw.value;
  }

  /** Send mail — JSON body (default) or raw MIME (base64, content-type text/plain). */
  async send(input: MailSendInput, signal?: AbortSignal): Promise<void> {
    if (input.mime !== null && input.mime !== undefined) {
      await this.graph.post<unknown>(`${this.userPath(input.mailbox)}/sendMail`, undefined, {
        rawBody: toBase64(input.mime),
        contentType: 'text/plain',
        delegatedUser: input.delegatedUser,
        signal,
        bucket: 'msgraph:sendMail',
      });
      return;
    }
    const message = {
      subject: input.subject,
      body: { contentType: 'html', content: input.body.replaceAll('\n', '<br>') },
      toRecipients: this.recipients(input.to),
      ...(input.cc !== undefined && input.cc.length > 0 ? { ccRecipients: this.recipients(input.cc) } : {}),
    };
    await this.graph.post<unknown>(
      input.mailbox.user === 'me'
        ? '/me/sendMail'
        : `${this.userPath(input.mailbox)}/sendMail`,
      { message, saveToSentItems: input.saveToSentItems ?? true },
      { delegatedUser: input.delegatedUser, signal, bucket: 'msgraph:sendMail' },
    );
  }

  /** Mark read/unread (delegated user mailbox). */
  async markRead(mailbox: MailboxRef, id: string, isRead: boolean, delegatedUser?: OnBehalfOfUser, signal?: AbortSignal): Promise<void> {
    await this.graph.patch<unknown>(`${this.userPath(mailbox)}/messages/${encodeURIComponent(id)}`, { isRead }, { delegatedUser, signal });
  }

  /** List folders. */
  async listFolders(mailbox: MailboxRef, signal?: AbortSignal): Promise<GraphMailFolder[]> {
    const raw = await this.graph.get<{ value: unknown[] }>(`${this.userPath(mailbox)}/mailFolders`, { signal });
    return (raw.value ?? []).map((f) => parseGraphPayload(GraphMailFolderSchema, f, 'mail folder'));
  }

  /** Create a folder. */
  async createFolder(mailbox: MailboxRef, displayName: string, signal?: AbortSignal): Promise<GraphMailFolder> {
    const raw = await this.graph.post<unknown>(`${this.userPath(mailbox)}/mailFolders`, { displayName }, { signal });
    return parseGraphPayload(GraphMailFolderSchema, raw, 'mail folder');
  }

  /** Map a mail message into a NormalizedMessage (channel = folder). */
  static toNormalized(mail: GraphMailMessage, now = Date.now()): NormalizedMessage {
    return NormalizedMessageSchema.parse({
      id: mail.id,
      platform: 'msgraph-mail',
      channelId: mail.parentFolderId ?? 'Inbox',
      channelType: 'dm',
      threadId: mail.internetMessageId,
      parentId: null,
      author: {
        platformUserId: mail.from?.emailAddress?.address ?? 'unknown',
        username: mail.from?.emailAddress?.address ?? 'unknown',
        displayName: mail.from?.emailAddress?.name,
        isBot: false,
        isSelf: false,
      },
      text: `${mail.subject ?? ''}\n\n${mail.body?.contentType === 'html' ? mail.bodyPreview : (mail.body?.content ?? mail.bodyPreview)}`,
      blocks: [],
      attachments: [],
      mentions: (mail.toRecipients ?? []).map((r) => ({
        platformUserId: r.emailAddress?.address ?? 'unknown',
        username: r.emailAddress?.address ?? 'unknown',
        displayName: r.emailAddress?.name,
        broadcast: false,
        channelId: null,
      })),
      reactions: [],
      createdAt: Date.parse(mail.receivedDateTime) || now,
      editedAt: null,
      deletedAt: null,
      delivery: { status: 'sent', at: null, error: null },
      language: null,
      pinned: false,
      silent: false,
      raw: null,
    });
  }

  private recipients(list: Array<{ email: string; name?: string }>): Array<Record<string, unknown>> {
    return list.map((r) => ({ emailAddress: { address: r.email, name: r.name ?? r.email } }));
  }

  private skipToken(nextLink: string | null | undefined): string | null {
    if (nextLink === null || nextLink === undefined) return null;
    const match = /[?&]\$skiptoken=([^&]+)/.exec(nextLink);
    return match !== null ? decodeURIComponent(match[1]!) : null;
  }
}
