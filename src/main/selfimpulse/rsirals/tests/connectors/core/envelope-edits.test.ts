/** Envelope mapping (blocks ↔ markdown, common mapper, previews) + edit/delete
 * propagation + attachment mapping/classification/validation. */
import { describe, expect, it } from 'vitest';
import {
  blocksToMarkdown,
  commonMapper,
  isSelfEcho,
  isValidChannelType,
  markdownToBlocks,
  normalizeCommonMessage,
  textPreview,
  threadRoot,
  type CommonPlatformMessage,
} from '../../../src/connectors/core/message-mapping/envelope.js';
import {
  EDIT_POLICIES,
  applyDelete,
  applyEdit,
  checkEditAllowed,
  computeEditSummary,
  isDeleted,
  isEdited,
  isThreaded,
  threadRootOf,
} from '../../../src/connectors/core/message-mapping/edits.js';
import {
  attachmentSummary,
  classifyAttachment,
  formatBytes,
  isContactPayload,
  isLocationPayload,
  makeLinkPreview,
  mapDiscordAttachment,
  mapMatrixAttachment,
  mapPlatformAttachment,
  mapSlackAttachment,
  mapTelegramAttachment,
  mapWhatsAppAttachment,
  validateAttachments,
  kindForMime,
} from '../../../src/connectors/core/message-mapping/attachments.js';
import { slackMentionStrategy } from '../../../src/connectors/core/message-mapping/mentions.js';
import { ConnectorStateError, ConnectorValidationError } from '../../../src/connectors/core/errors/index.js';
import type { NormalizedAttachment, NormalizedMessage } from '../../../src/connectors/core/schemas/message.js';
import { NormalizedAttachmentSchema, NormalizedMessageSchema } from '../../../src/connectors/core/schemas/message.js';

/** Build a schema-valid attachment from a partial literal (defaults applied). */
function att(partial: Partial<NormalizedAttachment>): NormalizedAttachment {
  return NormalizedAttachmentSchema.parse(partial);
}

function message(overrides: Partial<NormalizedMessage> = {}): NormalizedMessage {
  return NormalizedMessageSchema.parse({
    id: 'm1',
    platform: 'slack',
    channelId: 'C1',
    author: { platformUserId: 'U1', username: 'alice', displayName: 'Alice', isBot: false, isSelf: true },
    text: 'original text',
    createdAt: 1_700_000_000_000,
    ...overrides,
  });
}

describe('blocksToMarkdown / markdownToBlocks', () => {
  it('round-trips the block model through markdown', () => {
    const md = [
      '# Heading one',
      '',
      'first paragraph',
      '',
      '> quoted line',
      '> second quoted line',
      '',
      '- one',
      '- two',
      '',
      '1. first',
      '2. second',
      '',
      '---',
      '',
      '```ts',
      'const x = 1;',
      '```',
    ].join('\n');
    const blocks = markdownToBlocks(md);
    expect(blocks.map((b) => b.type)).toEqual(['heading', 'paragraph', 'quote', 'list', 'list', 'divider', 'code']);
    expect(blocksToMarkdown(blocks)).toBe(md);
  });

  it('maps list ordering and code language both ways', () => {
    const blocks = markdownToBlocks('- a\n- b');
    expect(blocks[0]).toEqual({ type: 'list', ordered: false, items: ['a', 'b'] });
    const ordered = markdownToBlocks('9. nine\n10. ten');
    expect(ordered[0]).toEqual({ type: 'list', ordered: true, items: ['nine', 'ten'] });
    const code = markdownToBlocks('```python\nprint(1)\n```');
    expect(code[0]).toEqual({ type: 'code', language: 'python', text: 'print(1)' });
  });

  it('collapses consecutive plain lines into one paragraph (soft wraps)', () => {
    const blocks = markdownToBlocks('line a\nline b');
    expect(blocks).toEqual([{ type: 'paragraph', text: 'line a\nline b' }]);
  });
});

describe('normalizeCommonMessage (reference inbound mapper)', () => {
  const mapperOpts = {
    platform: 'slack',
    mentionStrategy: slackMentionStrategy,
    mapAttachment: mapSlackAttachment,
  };

  const raw: CommonPlatformMessage = {
    id: 'msg-1',
    channel_id: 'C1',
    channel_type: 'channel',
    thread_id: 'thread-9',
    parent_id: 'msg-0',
    author_id: 'U1',
    author_username: 'alice',
    author_display_name: 'Alice',
    text: 'hello <@U2|bob> and <!here> in <#C9|general>',
    created_at: 1_700_000_000_000,
    attachments: [{ id: 'F1', name: 'cat.png', mimetype: 'image/png', size: 1234, url_private: 'https://files/cat.png' }],
    reactions: [{ emoji: '🎉', count: 2, user_ids: ['U1', 'U2'] }],
    pinned: true,
  };

  it('maps the common shape into a schema-valid NormalizedMessage', () => {
    const m = normalizeCommonMessage(raw, mapperOpts);
    expect(m.id).toBe('msg-1');
    expect(m.platform).toBe('slack');
    expect(m.threadId).toBe('thread-9');
    expect(m.parentId).toBe('msg-0');
    expect(m.author).toMatchObject({ platformUserId: 'U1', username: 'alice', displayName: 'Alice' });
    // platform markup was converted to uniform markdown + structured mentions
    expect(m.text).toBe('hello @bob and @here in #general');
    expect(m.mentions.map((x) => x.platformUserId)).toEqual(['U2', 'broadcast:here', 'C9']);
    // blocks were derived from the markdown
    expect(m.blocks).toEqual([{ type: 'paragraph', text: 'hello @bob and @here in #general' }]);
    // attachments ran through the platform adapter
    expect(m.attachments[0]).toMatchObject({ id: 'F1', filename: 'cat.png', kind: 'image', mimeType: 'image/png', sizeBytes: 1234, url: 'https://files/cat.png' });
    expect(m.reactions).toEqual([{ emoji: '🎉', count: 2, userIds: ['U1', 'U2'] }]);
    expect(m.pinned).toBe(true);
    expect(m.delivery.status).toBe('sent');
    expect(NormalizedMessageSchema.safeParse(m).success).toBe(true);
  });

  it('throws ConnectorValidationError on missing identity fields', () => {
    expect(() => normalizeCommonMessage({ ...raw, id: '' }, mapperOpts)).toThrow(ConnectorValidationError);
    const bad = { ...raw } as CommonPlatformMessage;
    delete (bad as Partial<CommonPlatformMessage>).channel_id;
    expect(() => normalizeCommonMessage(bad, mapperOpts)).toThrow(/missing id\/channel_id\/author_id/);
  });

  it('skips mention conversion when text is already markdown', () => {
    const m = normalizeCommonMessage({ ...raw, text: 'plain **bold** markdown', mentions_are_markdown: true }, {
      ...mapperOpts,
      textIsMarkdown: true,
    });
    expect(m.text).toBe('plain **bold** markdown');
  });

  it('commonMapper exposes the outbound direction too', () => {
    const mapper = commonMapper(mapperOpts);
    expect(mapper.platform).toBe('slack');
    const payload = mapper.fromNormalized({
      channelId: 'C1',
      text: 'hello',
      threadId: 't1',
      parentId: null,
      attachments: [],
      mentions: [{ platformUserId: 'U2', username: 'bob', displayName: null, broadcast: false, channelId: null }],
      silent: true,
      clientTag: 'tag-1',
    });
    expect(payload).toMatchObject({ channel_id: 'C1', thread_id: 't1', text: 'hello', silent: true, clientTag: 'tag-1' });
    expect(mapper.toNormalized(raw, { mode: 'personal' })).toBeInstanceOf(Object);
  });
});

describe('previews + thread helpers', () => {
  it('textPreview flattens whitespace, appends attachment summaries and truncates', () => {
    const m = message({ text: 'long   text\nwith   breaks', attachments: [att({ id: 'F1', filename: 'a.png', mimeType: 'image/png', kind: 'image', sizeBytes: 2048, url: 'u' })] });
    const preview = textPreview(m);
    expect(preview).toBe('long text with breaks [image: a.png (2.0KB)]');
    const long = message({ text: 'x'.repeat(300) });
    expect(textPreview(long, 20)).toHaveLength(20);
    expect(textPreview(long, 20).endsWith('…')).toBe(true);
    expect(textPreview(message({ text: '' }))).toBe('(no text)');
  });

  it('isSelfEcho / threadRoot / isValidChannelType', () => {
    expect(isSelfEcho(message(), 'U1')).toBe(true);
    expect(isSelfEcho(message(), 'U9')).toBe(true); // isSelf flag
    const other = message({ author: { platformUserId: 'U2', username: 'bob', displayName: 'Bob', isBot: false, isSelf: false } });
    expect(isSelfEcho(other, 'U1')).toBe(false);
    expect(threadRoot(message())).toBe('m1');
    expect(threadRoot(message({ threadId: 't1' }))).toBe('t1');
    expect(threadRoot(message({ parentId: 'p1' }))).toBe('p1');
    expect(isValidChannelType('dm')).toBe(true);
    expect(isValidChannelType('carrier-pigeon')).toBe(false);
  });
});

describe('edit/delete propagation', () => {
  const base = message({ createdAt: 1_000_000 });

  it('checkEditAllowed enforces deletion, ownership, window and count', () => {
    expect(checkEditAllowed(EDIT_POLICIES['whatsapp']!, base, 1_060_000)).toEqual({ allowed: true, reason: null });
    // deleted → never editable
    expect(checkEditAllowed(EDIT_POLICIES['whatsapp']!, { ...base, deletedAt: 1 }, 1_060_000).allowed).toBe(false);
    // other-authored → not editable
    const foreign = message({ createdAt: 1_000_000, author: { platformUserId: 'U2', username: 'bob', displayName: 'Bob', isBot: false, isSelf: false } });
    expect(checkEditAllowed(EDIT_POLICIES['whatsapp']!, foreign, 1_060_000).reason).toContain('someone else');
    // beyond the 15-minute WhatsApp window
    expect(checkEditAllowed(EDIT_POLICIES['whatsapp']!, base, 1_000_000 + 16 * 60_000).reason).toContain('edit window');
    // already-edited + maxEdits platforms refuse further edits
    expect(checkEditAllowed(EDIT_POLICIES['whatsapp']!, { ...base, editedAt: 5 }, 1_000_001).reason).toContain('at most 3 edits');
    // Slack has no limits
    expect(checkEditAllowed(EDIT_POLICIES['slack']!, { ...base, editedAt: 5 }, 9_999_999_999_999).allowed).toBe(true);
  });

  it('applyEdit is immutable, stamps editedAt and produces the event', () => {
    const { message: edited, event, summary } = applyEdit(base, 'totally new wording here', 1_030_000);
    expect(edited).not.toBe(base);
    expect(edited.text).toBe('totally new wording here');
    expect(edited.editedAt).toBe(1_030_000);
    expect(base.editedAt).toBeNull(); // original untouched
    expect(event).toEqual({
      type: 'message.edited',
      messageId: 'm1',
      platform: 'slack',
      channelId: 'C1',
      newText: 'totally new wording here',
      editedAt: 1_030_000,
    });
    expect(summary.wordsRemoved).toBe(2);
    expect(summary.wordsAdded).toBe(4);
    expect(summary.similarity).toBe(0); // disjoint word sets
  });

  it('applyEdit throws on policy violations and on tombstones', () => {
    expect(() => applyEdit(base, 'x', 1, EDIT_POLICIES['whatsapp']!)).not.toThrow();
    expect(() => applyEdit(base, 'x', 1_000_000 + 20 * 60_000, EDIT_POLICIES['whatsapp']!)).toThrow(ConnectorStateError);
    const dead = applyDelete(base, 5).message;
    expect(() => applyEdit(dead, 'x', 6)).toThrow(/deleted/);
  });

  it('applyDelete tombstones once and produces the event', () => {
    const { message: dead, event } = applyDelete(base, 1_000_050_000);
    expect(dead.deletedAt).toBe(1_000_050_000);
    expect(isDeleted(dead)).toBe(true);
    expect(event).toEqual({
      type: 'message.deleted',
      messageId: 'm1',
      platform: 'slack',
      channelId: 'C1',
      threadId: null,
      deletedAt: 1_000_050_000,
    });
    expect(() => applyDelete(dead, 1_000_060_000)).toThrow(/already deleted/);
  });

  it('computeEditSummary is 1 for identical text and 0-ish for disjoint text', () => {
    expect(computeEditSummary('same words here', 'same words here')).toMatchObject({ wordsAdded: 0, wordsRemoved: 0, similarity: 1 });
    expect(computeEditSummary('alpha beta', 'gamma delta')).toMatchObject({ wordsAdded: 2, wordsRemoved: 2, similarity: 0 });
  });

  it('thread predicates', () => {
    expect(isEdited(message({ editedAt: 9 }))).toBe(true);
    expect(isEdited(base)).toBe(false);
    expect(isThreaded(base)).toBe(false);
    expect(isThreaded(message({ parentId: 'p' }))).toBe(true);
    expect(threadRootOf(message({ threadId: 't', parentId: 'p' }))).toBe('t');
  });
});

describe('attachment classification + mapping', () => {
  it('classifies by mime then extension, with dimension hints', () => {
    expect(classifyAttachment('x.png', 'application/octet-stream')).toBe('image');
    expect(classifyAttachment('x.bin', 'video/mp4')).toBe('video');
    expect(classifyAttachment('x.bin', 'audio/ogg')).toBe('audio');
    expect(classifyAttachment('report.pdf', 'application/pdf')).toBe('file');
    expect(classifyAttachment('photo', '', { width: 100, height: 80 })).toBe('image');
    expect(kindForMime('image/webp')).toBe('image');
    expect(kindForMime('text/plain')).toBe('file');
  });

  it('detects location and contact payloads', () => {
    expect(isLocationPayload({ latitude: 1.5, longitude: 2.5 })).toBe(true);
    expect(isLocationPayload({ type: 'location' })).toBe(true);
    expect(isLocationPayload({})).toBe(false);
    expect(isContactPayload({ vcard: 'BEGIN:VCARD' })).toBe(true);
    expect(isContactPayload({})).toBe(false);
  });

  it('adapts slack file objects', () => {
    const a = mapSlackAttachment({
      id: 'F1',
      name: 'logo.png',
      mimetype: 'image/png',
      size: 4096,
      url_private: 'https://slack/files/F1',
      thumb_360: 'https://slack/thumbs/F1',
      title: 'The Logo',
      original_w: 640,
      original_h: 480,
    });
    expect(a).toMatchObject({
      id: 'F1', filename: 'logo.png', mimeType: 'image/png', kind: 'image',
      sizeBytes: 4096, url: 'https://slack/files/F1', thumbnailUrl: 'https://slack/thumbs/F1',
      title: 'The Logo', width: 640, height: 480,
    });
    expect(() => mapSlackAttachment({ name: 'no-id' })).toThrow(ConnectorValidationError);
  });

  it('adapts discord attachments with durations', () => {
    const a = mapDiscordAttachment({ id: 'A1', filename: 'clip.mp4', content_type: 'video/mp4', size: 1_000_000, url: 'https://cdn/clip.mp4', duration_secs: 12 });
    expect(a).toMatchObject({ id: 'A1', kind: 'video', durationMs: 12_000 });
    expect(mapDiscordAttachment({ id: 'A2', filename: 'x' }).mimeType).toBe('application/octet-stream');
  });

  it('adapts telegram photo and document objects', () => {
    const photo = mapTelegramAttachment({ _: 'photo', file_unique_id: 'P1', file_id: 'file-1', width: 100, height: 50 });
    expect(photo).toMatchObject({ id: 'P1', kind: 'image', filename: 'photo.jpg', uploadRef: 'file-1' });
    const doc = mapTelegramAttachment({ file_unique_id: 'D1', file_name: 'data.bin', mime_type: 'application/octet-stream', file_size: 10 });
    expect(doc).toMatchObject({ id: 'D1', kind: 'file' });
    expect(() => mapTelegramAttachment({})).toThrow(ConnectorValidationError);
  });

  it('adapts whatsapp media and matrix content', () => {
    const wa = mapWhatsAppAttachment({ id: 'W1', type: 'sticker', mime_type: 'image/webp', size: 2048, media_id: 'media-9' });
    expect(wa).toMatchObject({ id: 'W1', kind: 'image', uploadRef: 'media-9' });
    const mx = mapMatrixAttachment({ event_id: '$E1', msgtype: 'm.video', url: 'mxc://x', filename: 'movie.mp4', info: { mimetype: 'video/mp4', size: 5, w: 10, h: 20 } });
    expect(mx).toMatchObject({ id: '$E1', kind: 'video', mimeType: 'video/mp4', width: 10, height: 20 });
    expect(() => mapMatrixAttachment({})).toThrow(ConnectorValidationError);
  });

  it('dispatches per platform and rejects unknown platforms', () => {
    expect(mapPlatformAttachment('discord', { id: '9', filename: 'f.txt' }).id).toBe('9');
    expect(() => mapPlatformAttachment('icq', {})).toThrow(ConnectorValidationError);
  });

  it('builds link previews', () => {
    const p = makeLinkPreview('https://example.com/x', { title: 'Example', description: 'A page', thumbnailUrl: 'https://t' });
    expect(p).toMatchObject({ kind: 'link-preview', id: 'preview:https://example.com/x', title: 'Example', thumbnailUrl: 'https://t' });
    expect(attachmentSummary(p)).toBe('[link: Example]');
  });

  it('validates outbound attachments against connector limits', () => {
    const ok = validateAttachments(
      [att({ id: 'A', filename: 'a.png', mimeType: 'image/png', kind: 'image', sizeBytes: 100, url: 'https://x/a' })],
      { maxAttachments: 2, maxFileSizeBytes: 1000, allowedMimePrefixes: ['image/'] },
    );
    expect(ok).toEqual({ ok: true, violations: [] });

    const bad = validateAttachments(
      [
        att({ id: 'A', filename: 'a.png', mimeType: 'image/png', kind: 'image', sizeBytes: 100, url: 'https://x/a' }),
        att({ id: 'B', filename: 'b.pdf', mimeType: 'application/pdf', kind: 'file', sizeBytes: 5000, url: 'https://x/b' }),
        att({ id: 'C', filename: 'c.txt', mimeType: 'text/plain', kind: 'file', sizeBytes: 10 }),
      ],
      { maxAttachments: 2, maxFileSizeBytes: 1000, allowedMimePrefixes: ['image/'] },
    );
    expect(bad.ok).toBe(false);
    // count + B size + B mime + C mime + C no-source
    expect(bad.violations).toHaveLength(5);
  });

  it('summarizes and formats sizes', () => {
    expect(formatBytes(512)).toBe('512B');
    expect(formatBytes(2048)).toBe('2.0KB');
    expect(formatBytes(3 * 1024 * 1024)).toBe('3.0MB');
    expect(formatBytes(2 * 1024 * 1024 * 1024)).toBe('2.0GB');
    const a = mapSlackAttachment({ id: 'F1', name: 'deck.pdf', mimetype: 'application/pdf', size: 5_000_000, permalink: 'https://slack/p' });
    expect(attachmentSummary(a)).toBe('[file: deck.pdf (4.8MB)]');
  });
});
