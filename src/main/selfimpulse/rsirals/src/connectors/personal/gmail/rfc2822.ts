/**
 * RFC 2822 message builder — the inverse of gmail/mime.ts: builds a complete
 * wire-ready email (headers with RFC 2047 B-encoding, Date, Message-ID,
  * multipart/alternative for text+html, multipart/mixed wrapping attachments,
 * base64 body encoding, deterministic boundary generation). `send` on the Gmail
 * connector base64url-encodes this exact byte stream into `messages.send`.
 */
import { randomHex, toBase64 } from '../../../core/utils/index.js';
import { encodeHeaderValue } from './mime.js';

/** An outbound attachment (filename + mime + raw bytes). */
export interface OutgoingAttachment {
  filename: string;
  mimeType: string;
  content: Uint8Array;
  /** Inline content id (renders as <img src="cid:..."> in HTML bodies). */
  contentId?: string;
}

/** Options for building a message. */
export interface BuildRfc2822Options {
  from: string;
  to: readonly string[];
  cc?: readonly string[];
  bcc?: readonly string[];
  subject: string;
  /** Plain-text body. */
  text: string;
  /** Optional HTML alternative. */
  html?: string;
  attachments?: readonly OutgoingAttachment[];
  /** Threading headers (reply). */
  inReplyTo?: string | null;
  references?: readonly string[] | null;
  /** Message id (generated when omitted). */
  messageId?: string;
  /** Send-time (epoch ms; default now). */
  at?: number;
  /** Header block rendering line separator (tests pin this). */
  newline?: '\r\n' | '\n';
  /** Boundary entropy source (tests pin this). */
  boundary?: string;
}

/** Generated raw message. */
export interface BuiltMessage {
  raw: string;
  messageId: string;
  boundary: string;
  sizeBytes: number;
}

/** Escape a display name / header value (quotes + backslashes) + RFC 2047 fold. */
function headerAddress(name: string | null, email: string): string {
  if (name === null || name.length === 0) return email;
  const safe = encodeHeaderValue(name.replace(/[\r\n]+/g, ' '));
  if (safe.startsWith('=?')) return `${safe} <${email}>`;
  return `"${safe.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}" <${email}>`;
}

/** Normalize any line endings to the requested separator. */
function normalize(text: string, nl: string): string {
  return text.replace(/\r?\n/g, nl);
}

/** Build the complete raw RFC 2822 message. */
export function buildRfc2822(opts: BuildRfc2822Options): BuiltMessage {
  const nl = opts.newline ?? '\r\n';
  const boundary = opts.boundary ?? `----rsirals-${randomHex(12)}`;
  const altBoundary = `----rsirals-alt-${randomHex(12)}`;
  const messageId = opts.messageId ?? `<${randomHex(16)}@rsirals.local>`;
  const at = opts.at ?? Date.now();
  const lines: string[] = [];

  /* ---- headers ---- */
  lines.push(`From: ${headerAddress(null, opts.from)}`);
  if (opts.to.length > 0) {
    lines.push(`To: ${opts.to.join(', ')}`);
  }
  if (opts.cc !== undefined && opts.cc.length > 0) {
    lines.push(`Cc: ${opts.cc.join(', ')}`);
  }
  if (opts.bcc !== undefined && opts.bcc.length > 0) {
    // Bcc is stripped by MTAs; we include it for the APPEND-to-Sent case only
    lines.push(`Bcc: ${opts.bcc.join(', ')}`);
  }
  lines.push(`Subject: ${encodeHeaderValue(normalize(opts.subject, ' '))}`);
  lines.push(`Date: ${formatRfc2822Date(at)}`);
  lines.push(`Message-ID: ${messageId}`);
  if (opts.inReplyTo !== null && opts.inReplyTo !== undefined && opts.inReplyTo.length > 0) {
    lines.push(`In-Reply-To: ${opts.inReplyTo}`);
  }
  const refs = opts.references ?? (opts.inReplyTo ? [opts.inReplyTo] : []);
  if (refs.length > 0) {
    lines.push(`References: ${refs.join(' ')}`);
  }
  lines.push('MIME-Version: 1.0');

  /* ---- body assembly ---- */
  const textBody = normalize(opts.text, nl);
  const htmlBody = opts.html !== undefined ? normalize(opts.html, nl) : null;
  const attachments = opts.attachments ?? [];

  const textBlock = (): string[] => [
    'Content-Type: text/plain; charset="utf-8"',
    'Content-Transfer-Encoding: base64',
    '',
    ...base64Wrap(textBody, nl),
  ];
  const htmlBlock = (): string[] => [
    `Content-Type: text/html; charset="utf-8"`,
    `Content-Transfer-Encoding: base64`,
    '',
    ...base64Wrap(htmlBody!, nl),
  ];

  if (attachments.length > 0) {
    // multipart/mixed wrapping [multipart/alternative | text/plain + attachments...]
    const firstPart: string[] =
      htmlBody !== null
        ? [
            `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
            '',
            `--${altBoundary}`,
            ...textBlock(),
            `--${altBoundary}`,
            ...htmlBlock(),
            `--${altBoundary}--`,
          ]
        : [
            'Content-Type: text/plain; charset="utf-8"',
            'Content-Transfer-Encoding: base64',
            '',
            ...base64Wrap(textBody, nl),
          ];
    lines.push(`Content-Type: multipart/mixed; boundary="${boundary}"`, '', `--${boundary}`);
    lines.push(...firstPart);
    for (const att of attachments) {
      lines.push(`--${boundary}`);
      const cid = att.contentId !== undefined ? `Content-ID: <${att.contentId}>` : null;
      lines.push(
        `Content-Type: ${att.mimeType}; name="${encodeHeaderValue(att.filename)}"`,
        'Content-Transfer-Encoding: base64',
        `Content-Disposition: attachment; filename="${encodeHeaderValue(att.filename)}"`,
        ...(cid !== null ? [cid] : []),
        '',
      );
      lines.push(...base64WrapBytes(att.content, nl));
    }
    lines.push(`--${boundary}--`);
  } else if (htmlBody !== null) {
    // multipart/alternative text+html
    lines.push(`Content-Type: multipart/alternative; boundary="${altBoundary}"`, '', `--${altBoundary}`);
    lines.push(...textBlock(), `--${altBoundary}`, ...htmlBlock(), `--${altBoundary}--`);
  } else {
    // simple base64 text/plain
    lines.push('Content-Type: text/plain; charset="utf-8"', 'Content-Transfer-Encoding: base64', '');
    lines.push(...base64Wrap(textBody, nl));
  }

  const raw = lines.join(nl);
  return {
    raw,
    messageId,
    boundary,
    sizeBytes: new TextEncoder().encode(raw).length,
  };
}

/** Wrap base64 into 76-char lines per RFC 2045. */
export function base64Wrap(text: string, nl = '\r\n'): string[] {
  return base64WrapBytes(new TextEncoder().encode(text), nl);
}

/** Base64-encode bytes wrapped into 76-char lines. */
export function base64WrapBytes(bytes: Uint8Array, nl = '\r\n'): string[] {
  const b64 = toBase64(bytes);
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += 76) {
    lines.push(b64.slice(i, i + 76));
  }
  return lines.length > 0 ? lines : [''];
}

/**
 * RFC 5322 §3.3 date formatting (Thu, 05 Feb 2026 23:59:59 +0000).
 * Always renders in UTC with a `+0000` zone so the header is identical on
 * every host timezone (the wire format only needs a valid zone, and UTC keeps
 * output deterministic across machines).
 */
export function formatRfc2822Date(atMs: number): string {
  const d = new Date(atMs);
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${days[d.getUTCDay()]}, ${pad(d.getUTCDate())} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} +0000`;
}
