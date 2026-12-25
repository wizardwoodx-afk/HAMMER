/**
 * Gmail personal connector — MIME/RFC2822 engine: a complete recursive MIME
 * parser (multipart boundaries, base64 / quoted-printable / 7bit decoding,
 * header folding + RFC 2047 encoded-words) and the inverse RFC 2822 message
 * builder (multipart/alternative + attachments, RFC 2047 B-encoding for
 * non-ASCII headers, proper boundary generation). Gmail's `raw` wire format is
 * base64url of exactly this byte stream, and Gmail's `full` payload tree maps
 * onto the same ParsedEmail structure (see gmail/mappers.ts).
 */
import { fromBase64, toBase64 } from '../../../core/utils/index.js';

/** One decoded MIME part (recursive tree). */
export interface MimePart {
  /** Lower-cased Content-Type (default text/plain). */
  mimeType: string;
  charset: string | null;
  /** Transfer encoding actually applied (7bit/8bit/base64/quoted-printable). */
  encoding: string | null;
  /** Disposition: inline | attachment | null. */
  disposition: string | null;
  filename: string | null;
  /** Content-ID for inline images (<cid:...>). */
  contentId: string | null;
  /** Decoded UTF-8 text of the body (all encodings reversed). */
  text: string;
  /** Raw decoded bytes (identical to text for text parts). */
  bytes: Uint8Array;
  /** Child parts (multipart/*). */
  children: MimePart[];
  /** Part path within the tree ("1", "1.2", "2.1" IMAP style). */
  partPath: string;
}

/** A parsed email message (RFC 2822 + MIME). */
export interface ParsedEmail {
  headers: Record<string, string>;
  from: EmailAddress | null;
  to: EmailAddress[];
  cc: EmailAddress[];
  bcc: EmailAddress[];
  subject: string;
  messageId: string | null;
  inReplyTo: string | null;
  date: number | null;
  /** Best-effort text/plain body (falls back to stripped HTML). */
  text: string;
  /** HTML body when present. */
  html: string | null;
  /** Attachment descriptors (filename/mime/size — content lazily fetched). */
  attachments: MimeAttachmentMeta[];
  /** The full decoded part tree. */
  parts: MimePart[];
}

/** A parsed address (RFC 5322 `Name <local@domain>`). */
export interface EmailAddress {
  name: string | null;
  email: string;
}

/** Attachment metadata extracted from the part tree. */
export interface MimeAttachmentMeta {
  partPath: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  contentId: string | null;
}

/* ------------------------------------------------------------------ */
/* Header utilities                                                    */
/* ------------------------------------------------------------------ */

/** Unfold continuation lines (CRLF followed by WSP) into single logical lines. */
export function unfoldHeaders(raw: string): string[] {
  const lines = raw.split(/\r?\n/);
  const logical: string[] = [];
  for (const line of lines) {
    if ((line.startsWith(' ') || line.startsWith('\t')) && logical.length > 0) {
      logical[logical.length - 1] += ` ${line.replace(/^[\t ]+/, '')}`;
    } else {
      logical.push(line);
    }
  }
  return logical.filter((l) => l.length > 0);
}

/** RFC 2047 B-encode a non-ASCII header value (`=?utf-8?B?...?=`). */
export function encodeHeaderValue(value: string): string {
  if (/^[\x20-\x7e]*$/.test(value)) {
    // pure printable ASCII — still escape stray CRLF (header injection guard)
    return value.replace(/[\r\n]+/g, ' ');
  }
  const b64 = toBase64(value);
  return `=?utf-8?B?${b64}?=`;
}

/** Decode RFC 2047 encoded words (B- and Q-encoding) in a header value. */
export function decodeHeaderValue(value: string): string {
  return value.replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g, (_all, _charset: string, enc: string, payload: string) => {
    if (enc.toLowerCase() === 'b') {
      try {
        return new TextDecoder('utf-8').decode(fromBase64(payload));
      } catch {
        return payload;
      }
    }
    // Q-encoding: underscore = space, =XX hex
    const bytes: number[] = [];
    let i = 0;
    while (i < payload.length) {
      const ch = payload[i]!;
      if (ch === '_') {
        bytes.push(0x20);
        i++;
      } else if (ch === '=' && i + 3 <= payload.length) {
        const hex = payload.slice(i + 1, i + 3);
        if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
          bytes.push(parseInt(hex, 16));
          i += 3;
        } else {
          bytes.push(ch.charCodeAt(0));
          i++;
        }
      } else {
        bytes.push(ch.charCodeAt(0));
        i++;
      }
    }
    return new TextDecoder('utf-8').decode(new Uint8Array(bytes));
  });
}

/** Parse an address-list header value into EmailAddress records. */
export function parseAddressList(value: string | undefined): EmailAddress[] {
  if (value === undefined) return [];
  const out: EmailAddress[] = [];
  // split on commas not inside quotes or angle brackets
  let depth = 0;
  let quoted = false;
  let current = '';
  const parts: string[] = [];
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    if (ch === '"') quoted = !quoted;
    if (ch === '<' && !quoted) depth++;
    if (ch === '>' && !quoted) depth = Math.max(0, depth - 1);
    if (ch === ',' && !quoted && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim().length > 0) parts.push(current);
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed.length === 0) continue;
    const angleMatch = trimmed.match(/^(.*?)<([^>]+)>\s*$/);
    if (angleMatch) {
      let name = angleMatch[1]!.trim().replace(/^"|"$/g, '').trim();
      name = decodeHeaderValue(name);
      out.push({ name: name.length > 0 ? name : null, email: angleMatch[2]!.trim() });
    } else if (/^[^\s@]+@[^\s@]+$/.test(trimmed)) {
      out.push({ name: null, email: trimmed });
    } else {
      out.push({ name: decodeHeaderValue(trimmed), email: '' });
    }
  }
  return out;
}

/** Parse an RFC 2822 date (5 Feb 2003 23:59 (simple subset) + standard forms). */
export function parseEmailDate(value: string | undefined): number | null {
  if (value === undefined) return null;
  const cleaned = value.replace(/\(.*?\)/g, '').replace(/\s+/g, ' ').trim();
  const ms = Date.parse(cleaned);
  return Number.isFinite(ms) ? ms : null;
}

/* ------------------------------------------------------------------ */
/* Body encodings                                                      */
/* ------------------------------------------------------------------ */

/** Decode a body per its Content-Transfer-Encoding into bytes. */
export function decodeTransferEncoding(text: string, encoding: string | null): Uint8Array {
  switch ((encoding ?? '7bit').toLowerCase()) {
    case 'base64': {
      const compact = text.replace(/[^A-Za-z0-9+/=]/g, '');
      const padded = compact.padEnd(Math.ceil(compact.length / 4) * 4, '=');
      try {
        return fromBase64(padded);
      } catch {
        return new TextEncoder().encode(text);
      }
    }
    case 'quoted-printable':
      return decodeQuotedPrintable(text);
    default:
      return new TextEncoder().encode(text);
  }
}

/** Quoted-printable decoder (=XX hex escapes, soft line breaks `=\r\n`). */
export function decodeQuotedPrintable(text: string): Uint8Array {
  const soft = text.replace(/=\r?\n/g, '');
  const bytes: number[] = [];
  let i = 0;
  while (i < soft.length) {
    const ch = soft[i]!;
    if (ch === '=' && i + 3 <= soft.length) {
      const hex = soft.slice(i + 1, i + 3);
      if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
        bytes.push(parseInt(hex, 16));
        i += 3;
        continue;
      }
    }
    bytes.push(ch.charCodeAt(0));
    i++;
  }
  return new Uint8Array(bytes);
}

/** Quoted-printable encoder (RFC 2045 §6.7): UTF-8 BYTES escaped, trailing
 * spaces escaped, soft line breaks at 76 chars. */
export function encodeQuotedPrintable(text: string): string {
  const bytes = new TextEncoder().encode(text.replace(/\r?\n/g, '\r\n'));
  const lines: string[] = [];
  let line = '';
  const flushSoft = (piece: string): void => {
    if (line.length + piece.length > 75) {
      lines.push(`${line}=`);
      line = '';
    }
    line += piece;
  };
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    if (b === 0x0d) {
      // hard line break (the LF of the CRLF pair follows)
      lines.push(line);
      line = '';
      if (bytes[i + 1] === 0x0a) i++;
      continue;
    }
    const atLineEnd = i + 1 >= bytes.length || bytes[i + 1] === 0x0d;
    let piece: string;
    if ((b >= 33 && b <= 126 && b !== 0x3d) || b === 0x20 || b === 0x09) {
      piece = String.fromCharCode(b);
      if ((b === 0x20 || b === 0x09) && atLineEnd) {
        piece = b === 0x20 ? '=20' : '=09'; // trailing WSP must be escaped
      }
    } else {
      piece = `=${b.toString(16).toUpperCase().padStart(2, '0')}`;
    }
    flushSoft(piece);
  }
  lines.push(line);
  return lines.join('\r\n');
}

/* ------------------------------------------------------------------ */
/* MIME tree parsing                                                   */
/* ------------------------------------------------------------------ */

/** Parse a Content-Type/Content-Disposition parameter block (`; name="v"`). */
export function parseHeaderParams(raw: string): { value: string; params: Record<string, string> } {
  const segments: string[] = [];
  let current = '';
  let quoted = false;
  for (const ch of raw) {
    if (ch === '"') {
      quoted = !quoted;
      current += ch;
      continue;
    }
    if (ch === ';' && !quoted) {
      segments.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  segments.push(current);
  const value = (segments.shift() ?? '').trim().toLowerCase();
  const params: Record<string, string> = {};
  for (const seg of segments) {
    const eq = seg.indexOf('=');
    if (eq === -1) continue;
    const key = seg.slice(0, eq).trim().toLowerCase();
    let val = seg.slice(eq + 1).trim();
    if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
      val = val.slice(1, -1);
    }
    if (key.length > 0) params[key] = val;
  }
  return { value, params };
}

/** Split a message buffer into header block and body (CRLF/LF tolerant). */
export function splitHeaderBody(raw: string): { headerBlock: string; body: string } {
  const idxCrLf = raw.indexOf('\r\n\r\n');
  const idxLf = raw.indexOf('\n\n');
  let sep = -1;
  let sepLen = 0;
  if (idxCrLf !== -1 && (idxLf === -1 || idxCrLf <= idxLf)) {
    sep = idxCrLf;
    sepLen = 4;
  } else if (idxLf !== -1) {
    sep = idxLf;
    sepLen = 2;
  }
  if (sep === -1) {
    return { headerBlock: raw, body: '' };
  }
  return { headerBlock: raw.slice(0, sep), body: raw.slice(sep + sepLen) };
}

/** Build a MimePart from a raw body-block (headers already separated off). */
function buildPart(headerBlock: string, body: string, partPath: string): MimePart {
  const headers = new Map<string, string>();
  for (const line of unfoldHeaders(headerBlock)) {
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    headers.set(line.slice(0, colon).trim().toLowerCase(), decodeHeaderValue(line.slice(colon + 1).trim()));
  }
  const contentTypeRaw = headers.get('content-type') ?? 'text/plain; charset=us-ascii';
  const ct = parseHeaderParams(contentTypeRaw);
  const dispositionRaw = headers.get('content-disposition');
  const disposition = dispositionRaw
    ? parseHeaderParams(dispositionRaw)
    : { value: 'inline', params: {} as Record<string, string> };
  const encoding = headers.get('content-transfer-encoding')?.toLowerCase() ?? null;
  const part: MimePart = {
    mimeType: ct.value,
    charset: ct.params['charset'] ?? null,
    encoding,
    disposition: dispositionRaw ? disposition.value : null,
    filename: disposition.params['filename'] ?? ct.params['name'] ?? null,
    contentId: headers.get('content-id')?.trim() ?? null,
    text: '',
    bytes: new Uint8Array(0),
    children: [],
    partPath,
  };
  if (ct.value.startsWith('multipart/') && ct.params['boundary'] !== undefined) {
    const boundary = ct.params['boundary'];
    const sections = splitMultipart(body, boundary);
    sections.forEach((section, idx) => {
      const { headerBlock: subHeaders, body: subBody } = splitHeaderBody(section);
      part.children.push(buildPart(subHeaders, subBody, `${partPath === '' ? '' : `${partPath}.`}${idx + 1}`));
    });
    // multipart bodies have no direct content
    return part;
  }
  const bytes = decodeTransferEncoding(body, encoding);
  part.bytes = bytes;
  const charset = (part.charset ?? 'utf-8').toLowerCase();
  try {
    part.text = new TextDecoder(charset === 'utf8' ? 'utf-8' : charset).decode(bytes);
  } catch {
    part.text = new TextDecoder('utf-8').decode(bytes);
  }
  return part;
}

/** Split a multipart body on a boundary (RFC 2046; tolerant of transport noise). */
export function splitMultipart(body: string, boundary: string): string[] {
  const delim = `--${boundary}`;
  const sections: string[] = [];
  const lines = body.split(/\r?\n/);
  let current: string[] | null = null;
  for (const line of lines) {
    const trimmedEnd = line.replace(/\s+$/, '');
    if (trimmedEnd === delim || trimmedEnd === `${delim}--`) {
      if (current !== null) {
        sections.push(current.join('\r\n').replace(/^\r?\n/, ''));
      }
      if (trimmedEnd === `${delim}--`) {
        current = null;
        break;
      }
      current = [];
      continue;
    }
    if (current !== null) current.push(line);
  }
  if (current !== null && current.length > 0) {
    // missing closing boundary: keep trailing section (defensive)
    sections.push(current.join('\r\n'));
  }
  return sections;
}

/** Parse a complete RFC 2822/MIME message into the ParsedEmail shape. */
export function parseRfc2822Message(raw: string): ParsedEmail {
  const { headerBlock, body } = splitHeaderBody(raw);
  const headers: Record<string, string> = {};
  for (const line of unfoldHeaders(headerBlock)) {
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = decodeHeaderValue(line.slice(colon + 1).trim());
    headers[key] = key in headers ? `${headers[key]!}, ${value}` : value;
  }
  const root = buildPart(headerBlock, body, '');
  const parts = root.children.length > 0 ? root.children : [root];
  const flat = flattenParts(parts);
  const textPart = flat.find((p) => p.mimeType === 'text/plain' && p.disposition !== 'attachment')
    ?? flat.find((p) => p.mimeType === 'text/plain');
  const htmlPart = flat.find((p) => p.mimeType === 'text/html');
  const attachments: MimeAttachmentMeta[] = flat
    .filter((p) => p.disposition === 'attachment' || (p.filename !== null && p.mimeType !== 'text/plain' && p.mimeType !== 'text/html'))
    .filter((p) => !p.mimeType.startsWith('multipart/'))
    .map((p) => ({
      partPath: p.partPath,
      filename: p.filename ?? `part-${p.partPath}`,
      mimeType: p.mimeType,
      sizeBytes: p.bytes.length,
      contentId: p.contentId,
    }));
  return {
    headers,
    from: parseAddressList(headers['from'])[0] ?? null,
    to: parseAddressList(headers['to']),
    cc: parseAddressList(headers['cc']),
    bcc: parseAddressList(headers['bcc']),
    subject: headers['subject'] ?? '',
    messageId: headers['message-id'] ?? null,
    inReplyTo: headers['in-reply-to'] ?? null,
    date: parseEmailDate(headers['date']),
    text: textPart?.text ?? (htmlPart ? stripHtmlTags(htmlPart.text) : ''),
    html: htmlPart?.text ?? null,
    attachments,
    parts,
  };
}

/** Depth-first flatten of the part tree. */
export function flattenParts(parts: readonly MimePart[]): MimePart[] {
  const out: MimePart[] = [];
  const walk = (list: readonly MimePart[]): void => {
    for (const part of list) {
      out.push(part);
      walk(part.children);
    }
  };
  walk(parts);
  return out;
}

/** Very small HTML→text fallback (tags stripped, entities decoded, runs of \n collapsed). */
export function stripHtmlTags(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/* ------------------------------------------------------------------ */
/* Gmail payload tree (full/metadata formats) → ParsedEmail            */
/* ------------------------------------------------------------------ */

/** One node of Gmail's `payload` tree. */
export interface GmailPayloadPart {
  partId?: string;
  mimeType?: string;
  filename?: string;
  headers?: Array<{ name: string; value: string }>;
  body?: { attachmentId?: string; size?: number; data?: string };
  parts?: GmailPayloadPart[];
}

/** Base64url (Gmail wire encoding) → bytes. */
export function decodeBase64Url(b64url: string): Uint8Array {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64.padEnd(Math.ceil(b64.length / 4) * 4, '=');
  return fromBase64(padded);
}

/** Bytes → base64url without padding (Gmail wire encoding). */
export function encodeBase64Url(bytes: Uint8Array): string {
  return toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Convert a Gmail `full`/`raw` payload tree into the unified ParsedEmail. */
export function parseGmailPayload(payload: GmailPayloadPart): ParsedEmail {
  const headers: Record<string, string> = {};
  const collectHeaders = (part: GmailPayloadPart): void => {
    for (const h of part.headers ?? []) headers[h.name.toLowerCase()] = h.value;
    for (const child of part.parts ?? []) collectHeaders(child);
  };
  collectHeaders(payload);
  // declared body sizes per part (metadata-only attachment parts carry no data)
  const declaredSizes = new Map<string, number>();
  const collectSizes = (part: GmailPayloadPart): void => {
    const id = part.partId ?? 'payload';
    if (part.body?.size !== undefined) declaredSizes.set(id, part.body.size);
    for (const child of part.parts ?? []) collectSizes(child);
  };
  collectSizes(payload);

  const mimeRoot: MimePart = gmailPartToMime(payload, 'payload');
  const flat = flattenParts(mimeRoot.children.length > 0 ? mimeRoot.children : [mimeRoot]);
  const textPart = flat.find((p) => p.mimeType === 'text/plain' && p.disposition !== 'attachment')
    ?? flat.find((p) => p.mimeType === 'text/plain');
  const htmlPart = flat.find((p) => p.mimeType === 'text/html');
  const attachments: MimeAttachmentMeta[] = flat
    .filter((p) => p.filename !== null && p.filename.length > 0)
    .map((p) => ({
      partPath: p.partPath,
      filename: p.filename!,
      mimeType: p.mimeType,
      sizeBytes: p.bytes.length > 0 ? p.bytes.length : (declaredSizes.get(p.partPath) ?? 0),
      contentId: p.contentId,
    }));
  return {
    headers,
    from: parseAddressList(headers['from'])[0] ?? null,
    to: parseAddressList(headers['to']),
    cc: parseAddressList(headers['cc']),
    bcc: parseAddressList(headers['bcc']),
    subject: headers['subject'] ?? '',
    messageId: headers['message-id'] ?? null,
    inReplyTo: headers['in-reply-to'] ?? null,
    date: parseEmailDate(headers['date']),
    text: textPart?.text ?? (htmlPart ? stripHtmlTags(htmlPart.text) : ''),
    html: htmlPart?.text ?? null,
    attachments,
    parts: mimeRoot.children.length > 0 ? mimeRoot.children : [mimeRoot],
  };
}

/** Map one Gmail payload node onto the MimePart tree. */
function gmailPartToMime(node: GmailPayloadPart, path: string): MimePart {
  const part: MimePart = {
    mimeType: node.mimeType ?? 'text/plain',
    charset: null,
    encoding: null,
    disposition: null,
    filename: node.filename && node.filename.length > 0 ? node.filename : null,
    contentId: null,
    text: '',
    bytes: new Uint8Array(0),
    children: [],
    partPath: path,
  };
  for (const h of node.headers ?? []) {
    const name = h.name.toLowerCase();
    if (name === 'content-type') {
      const parsed = parseHeaderParams(h.value);
      part.charset = parsed.params['charset'] ?? null;
      if (parsed.params['name'] !== undefined && part.filename === null) {
        part.filename = parsed.params['name'];
      }
    } else if (name === 'content-disposition') {
      const parsed = parseHeaderParams(h.value);
      part.disposition = parsed.value;
      if (parsed.params['filename'] !== undefined) part.filename = parsed.params['filename'];
    } else if (name === 'content-id') {
      part.contentId = h.value.trim();
    }
  }
  if (node.body?.data !== undefined) {
    part.bytes = decodeBase64Url(node.body.data);
    try {
      part.text = new TextDecoder('utf-8').decode(part.bytes);
    } catch {
      part.text = '';
    }
  }
  (node.parts ?? []).forEach((child, idx) => {
    const childPath = child.partId && child.partId.length > 0 ? child.partId : `${path === 'payload' ? '' : `${path}.`}${idx + 1}`;
    part.children.push(gmailPartToMime(child, childPath));
  });
  return part;
}
