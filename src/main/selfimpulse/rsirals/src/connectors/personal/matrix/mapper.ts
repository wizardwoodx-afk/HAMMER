/**
 * Matrix message mapping (personal connector): room timeline events →
 * NormalizedMessage / ConnectorEvents — m.room.message (msgtype variants,
 * formatted_body HTML → markdown via the core matrixHtmlConverter), edits
 * (m.new_content + m.relates_to m.replace), reactions (m.annotation), and
 * redactions (m.room.redaction). Typing (m.typing) and read markers
 * (m.receipt) from the ephemeral sections map to typing events and delivery
 * status. Encrypted-room detection marks rooms unsupported with a clear
 * error (spec.matrix.org E2EE — m.megolm — is out of scope).
 */
import type { NormalizedMessage, SendMessageInput } from '../../core/schemas/message.js';
import { NormalizedMessageSchema, type NormalizedAttachment } from '../../core/schemas/message.js';
import { ConnectorValidationError } from '../../core/errors/index.js';
import { matrixHtmlConverter } from '../../core/message-mapping/markdown.js';
import { mentionsToMarkdown, renderMentions, matrixMentionStrategy } from '../../core/message-mapping/mentions.js';
import { mapMatrixAttachment } from '../../core/message-mapping/attachments.js';
import { markdownToBlocks } from '../../core/message-mapping/envelope.js';
import { applyDelete, applyEdit } from '../../core/message-mapping/edits.js';
import type { MatrixRoomEvent } from './schemas.js';
import { MatrixRoomEventSchema } from './schemas.js';

/** m.room.message msgtype → normalized channel semantics. */
export type MatrixMessageKind = 'text' | 'notice' | 'emote' | 'image' | 'file' | 'audio' | 'video' | 'location' | 'other';

/** Classify an m.room.message content msgtype. */
export function matrixMsgtypeOf(content: Record<string, unknown>): MatrixMessageKind {
  const msgtype = typeof content['msgtype'] === 'string' ? content['msgtype'] : '';
  switch (msgtype) {
    case 'm.text':
      return 'text';
    case 'm.notice':
      return 'notice';
    case 'm.emote':
      return 'emote';
    case 'm.image':
      return 'image';
    case 'm.file':
      return 'file';
    case 'm.audio':
      return 'audio';
    case 'm.video':
      return 'video';
    case 'm.location':
      return 'location';
    default:
      return 'other';
  }
}

/** True when the event is an edit of an earlier message (m.replace). */
export function isMatrixEdit(event: MatrixRoomEvent): { targetEventId: string; newText: string } | null {
  if (event.type !== 'm.room.message') return null;
  const relates = event.content['m.relates_to'] as { rel_type?: string; event_id?: string } | undefined;
  if (relates === undefined || relates.rel_type !== 'm.replace' || typeof relates.event_id !== 'string') return null;
  const newContent = event.content['m.new_content'] as { body?: string; formatted_body?: string } | undefined;
  if (newContent === undefined) return null;
  const body = typeof newContent.body === 'string' ? newContent.body : '';
  const formatted = typeof newContent.formatted_body === 'string' ? newContent.formatted_body : null;
  return { targetEventId: relates.event_id, newText: formatted !== null ? matrixHtmlConverter.toMarkdown(formatted) : body };
}

/** True when the event is a reaction (m.annotation). */
export function isMatrixReaction(event: MatrixRoomEvent): { targetEventId: string; key: string } | null {
  if (event.type !== 'm.reaction') return null;
  const relates = event.content['m.relates_to'] as { rel_type?: string; event_id?: string; key?: string } | undefined;
  if (relates === undefined || relates.rel_type !== 'm.annotation' || typeof relates.event_id !== 'string' || typeof relates.key !== 'string') {
    return null;
  }
  return { targetEventId: relates.event_id, key: relates.key };
}

/** Extract attachments from an m.room.message content body. */
function matrixAttachmentsOf(content: Record<string, unknown>, eventId: string): NormalizedAttachment[] {
  const msgtype = typeof content['msgtype'] === 'string' ? content['msgtype'] : '';
  if (!msgtype.startsWith('m.image') && !msgtype.startsWith('m.file') && !msgtype.startsWith('m.audio') && !msgtype.startsWith('m.video')) {
    return [];
  }
  return [mapMatrixAttachment({ event_id: eventId, url: typeof content['url'] === 'string' ? content['url'] : null, msgtype, body: typeof content['body'] === 'string' ? content['body'] : '', filename: typeof content['filename'] === 'string' ? content['filename'] : undefined, info: content['info'] })];
}

/**
 * Inbound: one m.room.message timeline event → NormalizedMessage.
 * formatted_body (org.matrix.custom.html) converts to markdown via the core
 * converter; `@user:server` pills are extracted into mentions.
 */
export function matrixMessageToNormalized(event: MatrixRoomEvent, roomId: string, selfUserId: string): NormalizedMessage {
  const content = event.content;
  const formatted = typeof content['format'] === 'string' && content['format'] === 'org.matrix.custom.html' && typeof content['formatted_body'] === 'string'
    ? matrixHtmlConverter.toMarkdown(content['formatted_body'])
    : typeof content['body'] === 'string'
      ? content['body']
      : '';
  const { text, mentions } = mentionsToMarkdown(formatted, matrixMentionStrategy);
  return NormalizedMessageSchema.parse({
    id: event.event_id,
    platform: 'matrix',
    channelId: roomId,
    channelType: 'channel',
    threadId: threadRootOfEvent(event),
    parentId: matrixReplyTarget(event),
    author: {
      platformUserId: event.sender,
      username: event.sender.split(':')[0]?.replace(/^@/, '') ?? event.sender,
      displayName: null,
      isBot: false,
      isSelf: event.sender === selfUserId,
    },
    text,
    blocks: markdownToBlocks(text),
    attachments: matrixAttachmentsOf(content, event.event_id),
    mentions,
    reactions: [],
    createdAt: event.origin_server_ts,
    editedAt: null,
    deletedAt: null,
    delivery: { status: 'sent', at: event.origin_server_ts, error: null },
    language: null,
    pinned: false,
    silent: false,
    raw: event as unknown,
  });
}

/** Inbound (m.text with m.relates_to in_reply_to): the reply target. */
export function matrixReplyTarget(event: MatrixRoomEvent): string | null {
  const relates = event.content['m.relates_to'] as { 'm.in_reply_to'?: { event_id?: string } } | undefined;
  const target = relates?.['m.in_reply_to'];
  return typeof target?.event_id === 'string' ? target.event_id : null;
}

/** The thread root of an event (m.relates_to.event_id for non-reply rels). */
function threadRootOfEvent(event: MatrixRoomEvent): string | null {
  const relates = event.content['m.relates_to'] as { event_id?: string; rel_type?: string } | undefined;
  if (relates === undefined || relates.rel_type === 'm.replace' || relates.rel_type === 'm.annotation') return null;
  return typeof relates.event_id === 'string' ? relates.event_id : null;
}

/** Outbound: SendMessageInput → m.room.message content (formatted_body HTML). */
export function matrixSendPayload(input: SendMessageInput, selfUserId: string): Record<string, unknown> {
  const rendered = renderMentions(input.text, input.mentions, matrixMentionStrategy);
  const formatted = matrixHtmlConverter.fromMarkdown(rendered);
  const content: Record<string, unknown> = {
    msgtype: 'm.text',
    body: rendered,
    format: 'org.matrix.custom.html',
    formatted_body: formatted,
  };
  if (input.parentId !== null || input.threadId !== null) {
    content['m.relates_to'] = { 'm.in_reply_to': { event_id: input.parentId ?? input.threadId } };
  }
  if (input.attachments.length > 0) {
    content['m.relates_to'] = { ...(content['m.relates_to'] as Record<string, unknown>), 'm.new_content_preview': input.attachments.length };
  }
  void selfUserId;
  return content;
}

/** Redaction event → the delete application (audit-friendly). */
export function applyMatrixRedaction(message: NormalizedMessage, at: number): ReturnType<typeof applyDelete> {
  return applyDelete(message, at);
}

/** Edit event → the edit application (audit-friendly). */
export function applyMatrixEdit(message: NormalizedMessage, newText: string, at: number): ReturnType<typeof applyEdit> {
  return applyEdit(message, newText, at);
}

/** Validate a raw room event (fail-closed inbound mapping). */
export function parseMatrixEvent(raw: unknown): MatrixRoomEvent {
  const parsed = MatrixRoomEventSchema.safeParse(raw);
  if (!parsed.success) {
    throw ConnectorValidationError.fromZod('matrix', parsed.error);
  }
  return parsed.data;
}
