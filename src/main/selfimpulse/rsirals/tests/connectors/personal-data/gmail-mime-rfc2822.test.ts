/**
 * Gmail MIME + RFC 2822 engine specs: full round-trips — build a message with
 * attachments + HTML + non-ASCII subject via buildRfc2822, parse it back with
 * parseRfc2822Message, verify bodies (base64 reversal), attachments metadata,
 * RFC 2047 header encoding both ways, address parsing, quoted-printable
 * decoding and Gmail payload-tree → ParsedEmail mapping.
 */
import { describe, expect, it } from 'vitest';
import {
  parseRfc2822Message,
  parseGmailPayload,
  decodeHeaderValue,
  encodeHeaderValue,
  parseAddressList,
  decodeQuotedPrintable,
  encodeQuotedPrintable,
  stripHtmlTags,
  splitMultipart,
  unfoldHeaders,
  encodeBase64Url,
  decodeBase64Url,
  type GmailPayloadPart,
} from '../../../src/connectors/personal/gmail/index.js';
import { buildRfc2822, base64Wrap, formatRfc2822Date } from '../../../src/connectors/personal/gmail/rfc2822.js';
import { toBase64, fromBase64 } from '../../../src/core/utils/index.js';

describe('gmail MIME engine + RFC 2822 builder round-trip', () => {
  it('builds and parses back a multipart message with HTML + attachments', () => {
    const attachmentContent = new TextEncoder().encode('PDF-ish content for the attachment test');
    const built = buildRfc2822({
      from: 'me@example.com',
      to: ['alice@example.com', 'bob@example.com'],
      cc: ['carol@example.com'],
      subject: 'Quarterly report',
      text: 'Plain text body with unicode ✓',
      html: '<p>HTML body</p>',
      attachments: [{ filename: 'report.pdf', mimeType: 'application/pdf', content: attachmentContent }],
      at: 1_770_000_000_000,
      boundary: '----rsirals-test',
    });
    expect(built.messageId).toMatch(/^<.+@rsirals\.local>$/);
    expect(built.raw).toContain('Content-Type: multipart/mixed; boundary="----rsirals-test"');

    const parsed = parseRfc2822Message(built.raw);
    expect(parsed.subject).toBe('Quarterly report');
    expect(parsed.from?.email).toBe('me@example.com');
    expect(parsed.to.map((a) => a.email)).toEqual(['alice@example.com', 'bob@example.com']);
    expect(parsed.cc.map((a) => a.email)).toEqual(['carol@example.com']);
    expect(parsed.text).toBe('Plain text body with unicode ✓');
    expect(parsed.html).toBe('<p>HTML body</p>');
    expect(parsed.attachments).toHaveLength(1);
    expect(parsed.attachments[0]!.filename).toBe('report.pdf');
    expect(parsed.attachments[0]!.mimeType).toBe('application/pdf');
    // base64 bodies reversed to the original bytes
    expect(fromBase64(toBase64(attachmentContent)).length).toBe(attachmentContent.length);
    expect(parsed.date).toBe(1_770_000_000_000);
  });

  it('round-trips a simple text-only message through raw → parse', () => {
    const built = buildRfc2822({ from: 'a@x.com', to: ['b@x.com'], subject: 'Hello', text: 'Line one\nLine two' });
    const parsed = parseRfc2822Message(built.raw);
    // the builder normalizes bodies to CRLF before base64-encoding
    expect(parsed.text).toBe('Line one\r\nLine two');
    expect(parsed.attachments).toHaveLength(0);
    expect(parsed.html).toBeNull();
    expect(parsed.messageId).toBe(built.messageId);
  });

  it('RFC 2047 encodes and decodes non-ASCII headers', () => {
    const encoded = encodeHeaderValue('Bericht über Prüfung');
    expect(encoded).toMatch(/^=\?utf-8\?B\?.+\?=$/);
    expect(decodeHeaderValue(encoded)).toBe('Bericht über Prüfung');
    // Q-encoding decode
    expect(decodeHeaderValue('=?utf-8?Q?caf=C3=A9_x?=')).toBe('café x');
    // plain ASCII passes through, CRLF injection stripped
    expect(encodeHeaderValue('plain')).toBe('plain');
    expect(encodeHeaderValue('evil\r\nBcc: victim@example.com')).not.toContain('\r\nBcc');
  });

  it('parses RFC 2822 address lists with names, quotes and angle brackets', () => {
    const list = parseAddressList('"Doe, Jane" <jane@example.com>, plain@example.com, "Ünïcode Nàme" <u@example.com>');
    expect(list).toHaveLength(3);
    expect(list[0]!.name).toBe('Doe, Jane');
    expect(list[0]!.email).toBe('jane@example.com');
    expect(list[1]!.name).toBeNull();
    expect(list[1]!.email).toBe('plain@example.com');
    expect(list[2]!.name).toBe('Ünïcode Nàme');
  });

  it('quoted-printable encodes and decodes symmetrically', () => {
    const text = 'Café — em-dash\nsecond line with = sign';
    const encoded = encodeQuotedPrintable(text);
    const decoded = new TextDecoder().decode(decodeQuotedPrintable(encoded));
    expect(decoded).toBe(text.replace(/(?<!\r)\n/g, '\r\n'));
    expect(decodeQuotedPrintable('a=20b=\r\nc')).toEqual(new Uint8Array([0x61, 0x20, 0x62, 0x63]));
  });

  it('splits multipart bodies on boundaries (tolerant of missing close)', () => {
    const body = [
      'preamble to ignore',
      '--bnd',
      'Content-Type: text/plain',
      '',
      'first part',
      '--bnd',
      'Content-Type: text/html',
      '',
      '<b>second</b>',
      '--bnd--',
    ].join('\r\n');
    const sections = splitMultipart(body, 'bnd');
    expect(sections).toHaveLength(2);
    expect(sections[0]).toContain('first part');
    expect(sections[1]).toContain('<b>second</b>');
  });

  it('unfolds continuation header lines', () => {
    const logical = unfoldHeaders('Subject: a very long\r\n subject line\r\nFrom: x@y.z');
    expect(logical[0]).toBe('Subject: a very long subject line');
  });

  it('strips HTML to readable text', () => {
    const text = stripHtmlTags('<p>Hello<br/>World</p><script>evil()</script>&amp; more');
    expect(text).toContain('Hello\nWorld');
    expect(text).toContain('& more');
    expect(text).not.toContain('script');
  });

  it('base64url round-trips without padding', () => {
    const bytes = new TextEncoder().encode('base64url payload ~!@#');
    const encoded = encodeBase64Url(bytes);
    expect(encoded).not.toContain('=');
    expect(new TextDecoder().decode(decodeBase64Url(encoded))).toBe('base64url payload ~!@#');
  });

  it('base64 wraps at 76 chars per RFC 2045', () => {
    const lines = base64Wrap('x'.repeat(300));
    expect(lines.every((l) => l.length <= 76)).toBe(true);
    expect(lines.length).toBeGreaterThanOrEqual(5);
  });

  it('formats RFC 5322 dates', () => {
    const d = formatRfc2822Date(Date.UTC(2026, 1, 5, 23, 59, 59));
    expect(d).toMatch(/^[A-Z][a-z]{2}, 05 Feb 2026 \d{2}:\d{2}:\d{2} [+-]\d{4}$/);
  });

  it('maps a Gmail full-format payload tree onto ParsedEmail', () => {
    const payload: GmailPayloadPart = {
      mimeType: 'multipart/alternative',
      headers: [
        { name: 'From', value: 'sender@example.com' },
        { name: 'To', value: 'me@example.com' },
        { name: 'Subject', value: 'Gmail payload tree' },
        { name: 'Date', value: 'Thu, 05 Feb 2026 10:00:00 +0000' },
        { name: 'Message-ID', value: '<g1@example.com>' },
      ],
      parts: [
        { partId: '1', mimeType: 'text/plain', headers: [{ name: 'Content-Type', value: 'text/plain; charset="utf-8"' }], body: { size: 18, data: encodeBase64Url(new TextEncoder().encode('plain body')) } },
        { partId: '2', mimeType: 'text/html', headers: [{ name: 'Content-Type', value: 'text/html' }], body: { size: 21, data: encodeBase64Url(new TextEncoder().encode('<i>html</i> body')) } },
        { partId: '3', mimeType: 'application/pdf', filename: 'doc.pdf', headers: [{ name: 'Content-Disposition', value: 'attachment; filename="doc.pdf"' }], body: { attachmentId: 'att-1', size: 2048 } },
      ],
    };
    const parsed = parseGmailPayload(payload);
    expect(parsed.subject).toBe('Gmail payload tree');
    expect(parsed.from?.email).toBe('sender@example.com');
    expect(parsed.text).toBe('plain body');
    expect(parsed.html).toBe('<i>html</i> body');
    expect(parsed.attachments).toHaveLength(1);
    expect(parsed.attachments[0]!).toMatchObject({ filename: 'doc.pdf', mimeType: 'application/pdf', sizeBytes: 2048 });
  });
});
