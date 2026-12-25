/**
 * Microsoft Graph message mapping (enterprise msgraph): Teams chatMessage →
 * NormalizedMessage and back, minimal HTML↔text conversion for Teams bodies
 * (Teams stores message bodies as HTML; the normalized envelope carries
 * markdown), channel id encoding (team/channel vs chat), and calendar event
 * ↔ NormalizedRecord mapping for the DataConnector surface.
 */
import type {
  ChannelInfo,
  NormalizedMessage,
  SendMessageInput,
} from '../../core/schemas/message.js';
import { NormalizedMessageSchema } from '../../core/schemas/message.js';
import type { NormalizedRecord, RecordActor } from '../../core/schemas/record.js';
import { ConnectorValidationError } from '../../core/errors/index.js';
import type { GraphChatMessage, GraphEvent } from './schemas.js';
import { parseGraphPayload, GraphChatMessageSchema } from './schemas.js';

/* ------------------------------------------------------------------ */
/* Channel id encoding                                                 */
/* ------------------------------------------------------------------ */

/** Encode a Teams channel target as a normalized channelId. */
export function channelKey(input: { teamId: string; channelId: string }): string {
  return `team:${input.teamId}:channel:${input.channelId}`;
}

/** Encode a chat target. */
export function chatKey(chatId: string): string {
  return `chat:${chatId}`;
}

/** Decode a normalized channelId into a Teams target. */
export function decodeChannelId(channelId: string): { kind: 'channel'; teamId: string; channelId: string } | { kind: 'chat'; chatId: string } | null {
  if (channelId.startsWith('chat:')) {
    const chatId = channelId.slice('chat:'.length);
    return chatId.length > 0 ? { kind: 'chat', chatId } : null;
  }
  const m = /^team:([^:]+):channel:(.+)$/.exec(channelId);
  if (m !== null) {
    return { kind: 'channel', teamId: m[1]!, channelId: m[2]! };
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* HTML ↔ text (Teams bodies are HTML)                                  */
/* ------------------------------------------------------------------ */

/** Very small, dependency-free HTML → text: tags dropped, entities decoded,
 * <br>/<p>/<div> → newlines, <a href> → [text](url). Graph bodies are
 * machine-generated from plain text sends, so a minimal grammar suffices. */
export function htmlToText(html: string): string {
  let out = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<a\s+[^>]*href="([^"]*)"[^>]*>(.*?)<\/a\s*>/gi, (_m, href: string, label: string) => `[${label}](${href})`)
    .replace(/<(strong|b)>/gi, '**')
    .replace(/<\/(strong|b)>/gi, '**')
    .replace(/<(em|i)>/gi, '*')
    .replace(/<\/(em|i)>/gi, '*')
    .replace(/<code>/gi, '`')
    .replace(/<\/code>/gi, '`')
    .replace(/<[^>]+>/g, '');
  out = out
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
  return out.trim();
}

/** Text/markdown → Teams HTML body content (escape + line breaks). */
export function textToHtml(text: string): string {
  const escaped = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
  return escaped.replace(/\n/g, '<br>');
}

/* ------------------------------------------------------------------ */
/* Teams chatMessage ↔ NormalizedMessage                               */
/* ------------------------------------------------------------------ */

/** Map a Teams chatMessage into NormalizedMessage (throws on malformed). */
export function graphChatMessageToNormalized(raw: unknown, selfUserId: string | null, now = Date.now()): NormalizedMessage {
  const msg = parseGraphPayload(GraphChatMessageSchema, raw, 'chatMessage');
  const channelId =
    msg.channelIdentity !== null
      ? channelKey({ teamId: msg.channelIdentity.teamId, channelId: msg.channelIdentity.channelId })
      : msg.chatId !== null
        ? chatKey(msg.chatId)
        : 'unknown';
  const authorId = msg.from?.user?.id ?? msg.from?.application?.id ?? 'unknown';
  const authorName = msg.from?.user?.displayName ?? msg.from?.application?.displayName ?? null;
  const message: NormalizedMessage = NormalizedMessageSchema.parse({
    id: msg.id,
    platform: 'msgraph',
    channelId,
    channelType: msg.channelIdentity !== null ? 'channel' : 'group-dm',
    threadId: msg.replyToId,
    parentId: msg.replyToId,
    author: {
      platformUserId: authorId,
      username: authorName ?? authorId,
      displayName: authorName,
      isBot: msg.from?.application !== null && msg.from?.application !== undefined,
      isSelf: selfUserId !== null && authorId === selfUserId,
    },
    text: msg.body.contentType === 'html' ? htmlToText(msg.body.content) : msg.body.content,
    blocks: [],
    attachments: msg.attachments
      .filter((a) => a.contentUrl !== null)
      .map((a, i) => ({
        id: a.id ?? `att-${i}`,
        filename: a.name ?? 'attachment',
        mimeType: a.contentType.length > 0 ? a.contentType : 'application/octet-stream',
        kind: 'file' as const,
        sizeBytes: 0,
        url: a.contentUrl,
        uploadRef: null,
        width: null,
        height: null,
        durationMs: null,
        thumbnailUrl: null,
        title: a.name,
        description: null,
      })),
    mentions: msg.mentions.map((m) => ({
      platformUserId: m.mentioned.user?.id ?? 'unknown',
      username: m.mentionText,
      displayName: m.mentioned.user?.displayName,
      broadcast: false,
      channelId: null,
    })),
    reactions: [],
    createdAt: Date.parse(msg.createdDateTime) || now,
    editedAt: msg.lastModifiedDateTime !== null ? Date.parse(msg.lastModifiedDateTime) || null : null,
    deletedAt: msg.deletedDateTime !== null ? Date.parse(msg.deletedDateTime) || null : null,
    delivery: { status: 'sent', at: null, error: null },
    language: null,
    pinned: false,
    silent: msg.importance === 'normal',
    raw: null,
  });
  return message;
}

/** Build the POST body for sending a Teams message from a SendMessageInput. */
export function normalizedToSendPayload(input: SendMessageInput, kind: 'channel' | 'chat'): Record<string, unknown> {
  if (input.attachments.length > 0) {
    throw new ConnectorValidationError('msgraph Teams attachments require hosted content URLs — pass via files API', 'msgraph', [
      { path: 'attachments', message: 'attachments not supported on plain sends' },
    ]);
  }
  const decoded = decodeChannelId(input.channelId);
  if (decoded === null) {
    throw new ConnectorValidationError(`invalid msgraph channel id '${input.channelId}'`, 'msgraph', [{ path: 'channelId', message: 'unparseable' }]);
  }
  if (decoded.kind !== kind) {
    throw new ConnectorValidationError(`channel id '${input.channelId}' is not a ${kind} target`, 'msgraph', [{ path: 'channelId', message: `expected ${kind}` }]);
  }
  const mentionMap = new Map(input.mentions.map((m) => [m.username ?? m.platformUserId, m.platformUserId]));
  const body: Record<string, unknown> = {
    body: { contentType: 'html', content: textToHtml(input.text) },
  };
  if (input.threadId !== null && input.threadId !== undefined) {
    body['replyToId'] = input.threadId;
  }
  if (input.mentions.length > 0) {
    body['mentions'] = input.mentions.map((m, i) => ({
      id: i,
      mentionText: m.username ?? m.platformUserId,
      mentioned: { user: { id: m.platformUserId, displayName: m.displayName ?? undefined, userIdentityType: 'aadUser' } },
    }));
    // weave <at> tags into the HTML body when the text references the handle
    let content = String(body['body'] !== undefined ? (body['body'] as Record<string, unknown>)['content'] : '');
    for (const [handle] of mentionMap) {
      content = content.replaceAll(`@${handle}`, `<at id="${[...mentionMap.keys()].indexOf(handle)}">${handle}</at>`);
    }
    (body['body'] as Record<string, unknown>)['content'] = content;
  }
  return body;
}

/* ------------------------------------------------------------------ */
/* Calendar event ↔ NormalizedRecord                                   */
/* ------------------------------------------------------------------ */

/** Map a Graph event into a NormalizedRecord (kind 'event'). */
export function graphEventToRecord(raw: GraphEvent, now = Date.now()): NormalizedRecord {
  return {
    id: raw.id,
    platform: 'msgraph',
    kind: 'event',
    title: raw.subject ?? '',
    description: raw.body?.contentType === 'html' ? htmlToText(raw.body.content) : (raw.body?.content ?? ''),
    status: raw.cancelled ? 'cancelled' : 'open',
    priority: 'none',
    assignees: raw.attendees.map((a) => ({
      platformUserId: a.emailAddress.address,
      displayName: a.emailAddress.name,
      email: a.emailAddress.address,
    })),
    reporter:
      raw.organizer?.emailAddress !== null && raw.organizer?.emailAddress !== undefined
        ? { platformUserId: raw.organizer.emailAddress.address, displayName: raw.organizer.emailAddress.name, email: raw.organizer.emailAddress.address }
        : null,
    labels: [],
    parentId: null,
    url: raw.webLink,
    attachments: [],
    timing: {
      startAt: Date.parse(raw.start.dateTime ?? '') || now,
      endAt: Date.parse(raw.end.dateTime ?? '') || null,
      allDay: (raw.start.dateTime ?? '').length === 10,
      timeZone: raw.start.timeZone,
    },
    createdAt: raw.createdDateTime !== null ? Date.parse(raw.createdDateTime) || now : now,
    updatedAt: raw.lastModifiedDateTime !== null ? Date.parse(raw.lastModifiedDateTime) || now : now,
    deletedAt: null,
    version: 1,
    fields: {
      location: raw.location?.displayName ?? null,
      attendees: raw.attendees.map((a) => ({ email: a.emailAddress.address, response: a.status.response })),
      onlineMeetingUrl: raw.onlineMeeting?.joinUrl ?? null,
    },
  };
}

/** Build the Graph event POST/PATCH body from record input fields. */
export function recordToGraphEventBody(input: {
  title: string;
  description?: string;
  timing?: { startAt: number; endAt: number | null; timeZone?: string | null };
  attendees?: RecordActor[];
  location?: string | null;
}): Record<string, unknown> {
  const body: Record<string, unknown> = { subject: input.title };
  if (input.description !== undefined) {
    body['body'] = { contentType: 'html', content: textToHtml(input.description) };
  }
  if (input.timing !== undefined) {
    body['start'] = {
      dateTime: new Date(input.timing.startAt).toISOString().replace(/\.\d{3}Z$/, ''),
      timeZone: input.timing.timeZone ?? 'UTC',
    };
    body['end'] = {
      dateTime: new Date(input.timing.endAt ?? input.timing.startAt + 3_600_000).toISOString().replace(/\.\d{3}Z$/, ''),
      timeZone: input.timing.timeZone ?? 'UTC',
    };
  }
  if (input.attendees !== undefined) {
    body['attendees'] = input.attendees.map((a) => ({
      emailAddress: { address: a.email ?? a.platformUserId, name: a.displayName ?? a.platformUserId },
      type: 'required',
    }));
  }
  if (input.location !== null && input.location !== undefined) {
    body['location'] = { displayName: input.location };
  }
  return body;
}

/** Teams channel → ChannelInfo (id carries the full team+channel key). */
export function graphChannelToInfo(teamId: string, raw: { id: string; displayName: string; membershipType: string; description: string | null }): ChannelInfo {
  return {
    id: channelKey({ teamId, channelId: raw.id }),
    name: raw.displayName,
    type: 'channel',
    parentId: null,
    topic: raw.description,
    memberCount: null,
    isPrivate: raw.membershipType === 'private',
    lastActiveAt: null,
  };
}

/** Re-export the raw chat-message type for API layers. */
export type { GraphChatMessage };
