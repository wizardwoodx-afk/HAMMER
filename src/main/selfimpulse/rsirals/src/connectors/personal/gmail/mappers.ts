/**
 * Gmail message → NormalizedRecord mapping. Emails surface as 'note' records:
 * title = subject, description = body text, labels = Gmail label names,
 * reporter = sender, assignees = recipients, parentId = threadId, timing =
 * internal date. Gmail-specific detail (snippet, labelIds, historyId,
 * unread, attachment parts) lives in `fields`.
 */
import { parseGmailPayload, type EmailAddress, type ParsedEmail } from './mime.js';
import type { GmailMessage } from './client.js';
import { NormalizedRecordSchema, type NormalizedRecord, type RecordActor } from '../../core/schemas/record.js';
import { ConnectorValidationError } from '../../core/errors/index.js';

/** Well-known Gmail system label ids → canonical names. */
export const GMAIL_SYSTEM_LABELS: Readonly<Record<string, string>> = {
  INBOX: 'inbox',
  SPAM: 'spam',
  TRASH: 'trash',
  UNREAD: 'unread',
  STARRED: 'starred',
  IMPORTANT: 'important',
  SENT: 'sent',
  DRAFT: 'draft',
  CATEGORY_PERSONAL: 'category/personal',
  CATEGORY_SOCIAL: 'category/social',
  CATEGORY_PROMOTIONS: 'category/promotions',
  CATEGORY_UPDATES: 'category/updates',
  CATEGORY_FORUMS: 'category/forums',
};

/** Resolve a label id to its display name (system labels canonicalized). */
export function labelDisplayName(id: string, labels: ReadonlyMap<string, string>): string {
  if (GMAIL_SYSTEM_LABELS[id] !== undefined) return GMAIL_SYSTEM_LABELS[id];
  return labels.get(id) ?? id;
}

/** Convert an email address into a RecordActor. */
export function actorFromAddress(address: EmailAddress | null): RecordActor | null {
  if (address === null || address.email.length === 0) return null;
  return {
    platformUserId: address.email,
    displayName: address.name,
    email: address.email,
  };
}

/** Parse a Gmail message's full payload into the unified ParsedEmail. */
export function parsedEmailOf(message: GmailMessage): ParsedEmail {
  const parsed = parseGmailPayload(message.payload);
  if (parsed.date === null && message.internalDate !== '0') {
    const ms = Number(message.internalDate);
    if (Number.isFinite(ms) && ms > 0) parsed.date = ms;
  }
  return parsed;
}

/** Gmail fields payload embedded into NormalizedRecord.fields. */
export interface GmailRecordFields {
  threadId: string;
  snippet: string;
  labelIds: string[];
  from: string | null;
  to: string[];
  cc: string[];
  html: string | null;
  unread: boolean;
  historyId: string;
  messageIdHeader: string | null;
  inReplyTo: string | null;
}

/** Map a Gmail message + label table into the unified record envelope. */
export function mapGmailMessage(
  message: GmailMessage,
  labels: ReadonlyMap<string, string>,
  platform = 'gmail',
): NormalizedRecord {
  const email = parsedEmailOf(message);
  const at = email.date ?? (Number(message.internalDate) || 0);
  const from = actorFromAddress(email.from);
  const record: NormalizedRecord = {
    id: message.id,
    platform,
    kind: 'note',
    title: email.subject,
    description: email.text,
    status: 'open',
    priority: 'none',
    assignees: email.to.map((a) => actorFromAddress(a)).filter((a): a is RecordActor => a !== null),
    reporter: from,
    labels: message.labelIds.map((id) => labelDisplayName(id, labels)),
    parentId: message.threadId,
    url: `https://mail.google.com/mail/u/0/#inbox/${message.id}`,
    attachments: email.attachments.map((att, idx) => ({
      id: `${message.id}-att-${idx}`,
      filename: att.filename,
      mimeType: att.mimeType,
      kind: 'file',
      sizeBytes: att.sizeBytes,
      url: null,
      uploadRef: null,
      width: null,
      height: null,
      durationMs: null,
      thumbnailUrl: null,
      title: att.filename,
      description: null,
    })),
    timing: null,
    createdAt: at,
    updatedAt: at,
    deletedAt: null,
    version: 1,
    fields: {
      threadId: message.threadId,
      snippet: message.snippet,
      labelIds: [...message.labelIds],
      from: from?.email ?? null,
      to: email.to.map((a) => a.email),
      cc: email.cc.map((a) => a.email),
      html: email.html,
      unread: message.labelIds.includes('UNREAD'),
      historyId: message.historyId,
      messageIdHeader: email.messageId,
      inReplyTo: email.inReplyTo,
    } satisfies GmailRecordFields,
  };
  const parsed = NormalizedRecordSchema.safeParse(record);
  if (!parsed.success) {
    throw ConnectorValidationError.fromZod('gmail', parsed.error);
  }
  return parsed.data;
}

/** Build a Gmail search query (`q`) from a record query. */
export function buildSearchQuery(opts: { search?: string | null; updatedSince?: number | null; labelIds?: readonly string[] }): string {
  const terms: string[] = [];
  if (opts.labelIds !== undefined && opts.labelIds.length > 0) {
    for (const id of opts.labelIds) terms.push(`label:${id}`);
  }
  if (opts.updatedSince !== null && opts.updatedSince !== undefined && opts.updatedSince > 0) {
    terms.push(`after:${Math.floor(opts.updatedSince / 1000)}`);
  }
  if (opts.search !== null && opts.search !== undefined && opts.search.length > 0) {
    // pass through user search terms verbatim (Gmail q syntax documented in README)
    terms.push(opts.search);
  }
  return terms.join(' ');
}

/** Extract the attachments content fetch descriptor list from a record. */
export function attachmentMetaOf(record: NormalizedRecord): Array<{ partPath: string; filename: string; mimeType: string }> {
  const fields = record.fields as Partial<GmailRecordFields>;
  void fields;
  return record.attachments.map((a) => ({
    partPath: a.id.includes('-att-') ? a.id.split('-att-')[1]! : '0',
    filename: a.filename,
    mimeType: a.mimeType,
  }));
}
