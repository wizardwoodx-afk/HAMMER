/**
 * Attachment + attachment-type mapping (message-mapping): classify inbound
 * files by mime/extension into the unified `AttachmentKind`, adapt per-platform
 * raw attachment objects (Slack file, Discord attachment, Telegram document,
 * WhatsApp media, Matrix m.image content) into `NormalizedAttachment`, and
 * validate outbound attachments against connector limits.
 */
import { ConnectorValidationError } from '../errors/index.js';
import type { AttachmentKind, NormalizedAttachment } from '../schemas/message.js';
import { NormalizedAttachmentSchema } from '../schemas/message.js';

/* ------------------------------------------------------------------ */
/* Classification                                                     */
/* ------------------------------------------------------------------ */

const IMAGE_MIME = /^image\//;
const VIDEO_MIME = /^video\//;
const AUDIO_MIME = /^audio\//;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|tiff?|heic|avif)$/i;
const VIDEO_EXT = /\.(mp4|mov|mkv|webm|avi|m4v)$/i;
const AUDIO_EXT = /\.(mp3|wav|ogg|m4a|flac|aac|opus)$/i;

/** Location payloads (WhatsApp/Telegram live locations). */
export function isLocationPayload(raw: Record<string, unknown>): boolean {
  return (
    (typeof raw['latitude'] === 'number' && typeof raw['longitude'] === 'number') ||
    raw['type'] === 'location' ||
    raw['_'] === 'messageLocation'
  );
}

/** Contact payloads (vCard-ish). */
export function isContactPayload(raw: Record<string, unknown>): boolean {
  return raw['type'] === 'contact' || typeof raw['vcard'] === 'string' || typeof raw['contact'] === 'object';
}

/** Classify an attachment from filename + mime type. */
export function classifyAttachment(filename: string, mimeType: string, hints: { width?: number | null; height?: number | null } = {}): AttachmentKind {
  if (IMAGE_MIME.test(mimeType) || IMAGE_EXT.test(filename)) return 'image';
  if (VIDEO_MIME.test(mimeType) || VIDEO_EXT.test(filename)) return 'video';
  if (AUDIO_MIME.test(mimeType) || AUDIO_EXT.test(filename)) return 'audio';
  if (hints.width !== undefined && hints.width !== null && hints.height !== undefined && hints.height !== null && mimeType === '') return 'image';
  return 'file';
}

/** Map a mime type to the unified kind (link previews are classified by caller). */
export function kindForMime(mimeType: string): AttachmentKind {
  if (IMAGE_MIME.test(mimeType)) return 'image';
  if (VIDEO_MIME.test(mimeType)) return 'video';
  if (AUDIO_MIME.test(mimeType)) return 'audio';
  return 'file';
}

/* ------------------------------------------------------------------ */
/* Inbound per-platform adapters                                      */
/* ------------------------------------------------------------------ */

/** Slack `file` object → NormalizedAttachment. */
export function mapSlackAttachment(raw: Record<string, unknown>): NormalizedAttachment {
  const id = String(raw['id'] ?? '');
  if (!id) throw new ConnectorValidationError('slack file missing id', 'slack', []);
  const filename = String(raw['name'] ?? raw['title'] ?? '');
  const mimeType = String(raw['mimetype'] ?? 'application/octet-stream');
  const kind = raw['filetype'] === 'mp4' ? 'video' : classifyAttachment(filename, mimeType);
  return NormalizedAttachmentSchema.parse({
    id,
    filename,
    mimeType,
    kind,
    sizeBytes: Number(raw['size'] ?? 0),
    url: raw['url_private'] ? String(raw['url_private']) : raw['permalink'] ? String(raw['permalink']) : null,
    uploadRef: null,
    width: numOrNull(raw['original_w'] ?? raw['thumb_w']),
    height: numOrNull(raw['original_h'] ?? raw['thumb_h']),
    durationMs: null,
    thumbnailUrl: raw['thumb_360'] ? String(raw['thumb_360']) : null,
    title: raw['title'] ? String(raw['title']) : null,
    description: null,
  });
}

/** Discord `attachment` object → NormalizedAttachment. */
export function mapDiscordAttachment(raw: Record<string, unknown>): NormalizedAttachment {
  const id = String(raw['id'] ?? '');
  if (!id) throw new ConnectorValidationError('discord attachment missing id', 'discord', []);
  const filename = String(raw['filename'] ?? '');
  const mimeType = String(raw['content_type'] ?? '');
  return NormalizedAttachmentSchema.parse({
    id,
    filename,
    mimeType: mimeType || 'application/octet-stream',
    kind: classifyAttachment(filename, mimeType),
    sizeBytes: Number(raw['size'] ?? 0),
    url: raw['url'] ? String(raw['url']) : null,
    uploadRef: null,
    width: numOrNull(raw['width']),
    height: numOrNull(raw['height']),
    durationMs: numOrNull(raw['duration_secs']) !== null ? Number(raw['duration_secs']) * 1000 : null,
    thumbnailUrl: null,
    title: null,
    description: null,
  });
}

/** Telegram document/photo/audio/video (via file objects) → NormalizedAttachment. */
export function mapTelegramAttachment(raw: Record<string, unknown>): NormalizedAttachment {
  const id = String(raw['file_unique_id'] ?? raw['file_id'] ?? '');
  if (!id) throw new ConnectorValidationError('telegram file missing file_unique_id', 'telegram', []);
  const isPhoto = raw['_'] === 'photo' || raw['type'] === 'photo';
  const filename = String(raw['file_name'] ?? (isPhoto ? 'photo.jpg' : 'document'));
  const mimeType = String(raw['mime_type'] ?? (isPhoto ? 'image/jpeg' : 'application/octet-stream'));
  const kind = isPhoto ? 'image' : classifyAttachment(filename, mimeType);
  return NormalizedAttachmentSchema.parse({
    id,
    filename,
    mimeType,
    kind,
    sizeBytes: Number(raw['file_size'] ?? 0),
    // Telegram exposes files through the bot API getFile endpoint, not URLs.
    url: null,
    uploadRef: raw['file_id'] ? String(raw['file_id']) : null,
    width: numOrNull(raw['width']),
    height: numOrNull(raw['height']),
    durationMs: numOrNull(raw['duration']) !== null ? Number(raw['duration']) * 1000 : null,
    thumbnailUrl: null,
    title: null,
    description: null,
  });
}

/** WhatsApp media message → NormalizedAttachment. */
export function mapWhatsAppAttachment(raw: Record<string, unknown>): NormalizedAttachment {
  const id = String(raw['id'] ?? '');
  if (!id) throw new ConnectorValidationError('whatsapp media missing id', 'whatsapp', []);
  const mediaType = String(raw['type'] ?? '');
  const mimeType = String(raw['mime_type'] ?? '');
  const kindMap: Record<string, AttachmentKind> = {
    image: 'image',
    video: 'video',
    audio: 'audio',
    sticker: 'image',
    document: 'file',
  };
  return NormalizedAttachmentSchema.parse({
    id,
    filename: String(raw['filename'] ?? mediaType),
    mimeType: mimeType || 'application/octet-stream',
    kind: kindMap[mediaType] ?? 'file',
    sizeBytes: Number(raw['size'] ?? 0),
    url: null,
    uploadRef: raw['media_id'] ? String(raw['media_id']) : null,
    width: numOrNull(raw['width']),
    height: numOrNull(raw['height']),
    durationMs: null,
    thumbnailUrl: raw['thumbnail'] ? String(raw['thumbnail']) : null,
    title: null,
    description: null,
  });
}

/** Matrix `m.image`/`m.video`/... content → NormalizedAttachment. */
export function mapMatrixAttachment(raw: Record<string, unknown>): NormalizedAttachment {
  const id = String(raw['event_id'] ?? raw['url'] ?? '');
  if (!id) throw new ConnectorValidationError('matrix media missing event_id/url', 'matrix', []);
  const msgType = String(raw['msgtype'] ?? 'm.file');
  const mimeType = String(raw['info'] && typeof raw['info'] === 'object' ? (raw['info'] as Record<string, unknown>)['mimetype'] ?? '' : '');
  const info = (raw['info'] as Record<string, unknown> | undefined) ?? {};
  const kindMap: Record<string, AttachmentKind> = {
    'm.image': 'image',
    'm.video': 'video',
    'm.audio': 'audio',
    'm.file': 'file',
  };
  return NormalizedAttachmentSchema.parse({
    id,
    filename: String(raw['filename'] ?? raw['body'] ?? ''),
    mimeType: mimeType || 'application/octet-stream',
    kind: kindMap[msgType] ?? 'file',
    sizeBytes: Number(info['size'] ?? 0),
    url: raw['url'] ? String(raw['url']) : null,
    uploadRef: null,
    width: numOrNull(info['w']),
    height: numOrNull(info['h']),
    durationMs: numOrNull(info['duration']),
    thumbnailUrl: null,
    title: null,
    description: null,
  });
}

/** Build a link-preview attachment from OpenGraph-ish data. */
export function makeLinkPreview(url: string, og: { title?: string; description?: string; thumbnailUrl?: string }): NormalizedAttachment {
  return NormalizedAttachmentSchema.parse({
    id: `preview:${url}`,
    filename: '',
    mimeType: 'text/html',
    kind: 'link-preview',
    sizeBytes: 0,
    url,
    uploadRef: null,
    width: null,
    height: null,
    durationMs: null,
    thumbnailUrl: og.thumbnailUrl ?? null,
    title: og.title ?? null,
    description: og.description ?? null,
  });
}

const PLATFORM_ADAPTERS: Record<string, (raw: Record<string, unknown>) => NormalizedAttachment> = {
  slack: mapSlackAttachment,
  discord: mapDiscordAttachment,
  telegram: mapTelegramAttachment,
  whatsapp: mapWhatsAppAttachment,
  matrix: mapMatrixAttachment,
};

/** Dispatch an inbound raw attachment by platform id. */
export function mapPlatformAttachment(platform: string, raw: Record<string, unknown>): NormalizedAttachment {
  const adapter = PLATFORM_ADAPTERS[platform];
  if (!adapter) {
    throw new ConnectorValidationError(`no attachment adapter for platform '${platform}'`, platform, []);
  }
  return adapter(raw);
}

/* ------------------------------------------------------------------ */
/* Outbound validation + summaries                                    */
/* ------------------------------------------------------------------ */

/** Connector attachment limits. */
export interface AttachmentLimits {
  maxAttachments: number;
  maxFileSizeBytes: number;
  /** Allowed mime prefixes (e.g. ['image/', 'video/']); empty = all. */
  allowedMimePrefixes?: readonly string[];
}

/** Validation outcome for an outbound attachment list. */
export interface AttachmentValidation {
  ok: boolean;
  violations: string[];
}

/** Validate an outbound attachment list against connector limits. */
export function validateAttachments(attachments: readonly NormalizedAttachment[], limits: AttachmentLimits): AttachmentValidation {
  const violations: string[] = [];
  if (attachments.length > limits.maxAttachments) {
    violations.push(`${attachments.length} attachments exceed the maximum of ${limits.maxAttachments}`);
  }
  for (const a of attachments) {
    if (a.sizeBytes > limits.maxFileSizeBytes) {
      violations.push(`'${a.filename || a.id}' is ${a.sizeBytes} bytes (max ${limits.maxFileSizeBytes})`);
    }
    if (limits.allowedMimePrefixes && limits.allowedMimePrefixes.length > 0) {
      const allowed = limits.allowedMimePrefixes.some((p) => a.mimeType.startsWith(p));
      if (!allowed) violations.push(`mimeType '${a.mimeType}' not allowed for '${a.filename || a.id}'`);
    }
    if (!a.url && !a.uploadRef && a.kind !== 'location' && a.kind !== 'contact') {
      violations.push(`'${a.filename || a.id}' has neither url nor uploadRef`);
    }
  }
  return { ok: violations.length === 0, violations };
}

/** Human-readable one-line summary (used in text previews + audit logs). */
export function attachmentSummary(a: NormalizedAttachment): string {
  const size = a.sizeBytes > 0 ? ` (${formatBytes(a.sizeBytes)})` : '';
  const name = a.filename || a.title || a.id;
  if (a.kind === 'link-preview' && a.url) return `[link: ${a.title ?? a.url}]`;
  return `[${a.kind}: ${name}${size}]`;
}

/** Format byte sizes for summaries. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)}GB`;
}

function numOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}
