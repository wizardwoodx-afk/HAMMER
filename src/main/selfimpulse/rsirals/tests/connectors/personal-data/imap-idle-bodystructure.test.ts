/**
 * IMAP IDLE + BODYSTRUCTURE specs: a real IDLE session against the scripted
 * server (enter → push EXISTS from `deliver` → DONE → tagged completion →
 * resolve with events), the IDLE push loop re-entering after wake, timeout
 * wake without pushes, and the BODYSTRUCTURE engine over hand-built atom
 * trees — multipart/alternative + attachments, part numbering, disposition
 * filenames, message/rfc822 nesting, and the part-lookup helpers
 * (first text part, html part, attachments, findByNumber, describe).
 */
import { describe, expect, it } from 'vitest';
import { ImapClient, type ImapIdleEvent } from '../../../src/connectors/personal/email-imap/imap-client.js';
import { parseBodyStructure, flattenBodyParts, findFirstTextPart, findHtmlPart, attachmentParts, findPartByNumber, describeBodyStructure } from '../../../src/connectors/personal/email-imap/bodystructure.js';
import { tokenizeImapLine, type ImapRawLine } from '../../../src/connectors/personal/email-imap/imap-parser.js';
import { ScriptedImapServer, waitFor } from './helpers.js';
import { buildRfc2822 } from '../../../src/connectors/personal/gmail/rfc2822.js';

/** Tokenize one wire line (BODYSTRUCTURE atom trees in tests). */
function atoms(wire: string): ReturnType<typeof tokenizeImapLine> {
  const line: ImapRawLine = { segments: [wire], bytes: 0 };
  return tokenizeImapLine(line);
}

describe('BODYSTRUCTURE parsing', () => {
  it('parses multipart/alternative with children and part numbers', () => {
    const wire = '(("TEXT" "PLAIN" ("CHARSET" "utf-8") NIL NIL "7BIT" 12 1)("TEXT" "HTML" ("CHARSET" "utf-8") NIL NIL "7BIT" 20 2) "ALTERNATIVE" ("BOUNDARY" "b") NIL NIL)';
    const part = parseBodyStructure(atoms(wire)[0]!)!;
    expect(part.mimeType).toBe('multipart/alternative');
    expect(part.partNumber).toBe('');
    expect(part.children).toHaveLength(2);
    expect(part.children[0]).toMatchObject({ partNumber: '1', mimeType: 'text/plain', encoding: '7BIT', sizeBytes: 12, lines: 1, charset: 'utf-8' });
    expect(part.children[1]).toMatchObject({ partNumber: '2', mimeType: 'text/html' });
  });

  it('extracts attachment dispositions, filenames and params', () => {
    const wire = '("APPLICATION" "PDF" ("NAME" "report.pdf") NIL NIL "BASE64" 2048 NIL ("ATTACHMENT" ("FILENAME" "report.pdf")) "EN" "LOCATION")';
    const part = parseBodyStructure(atoms(wire)[0]!)!;
    expect(part.mimeType).toBe('application/pdf');
    expect(part.disposition).toBe('attachment');
    expect(part.filename).toBe('report.pdf');
    expect(part.params['NAME']).toBe('report.pdf');
    expect(part.encoding).toBe('BASE64');
    expect(part.lines).toBeNull();
  });

  it('parses a full multipart/mixed + alternative + attachment tree with numbering', () => {
    const wire = '((("TEXT" "PLAIN" ("CHARSET" "utf-8") NIL NIL "BASE64" 40 1)("TEXT" "HTML" ("CHARSET" "utf-8") NIL NIL "BASE64" 60 2) "ALTERNATIVE" ("BOUNDARY" "a1") NIL NIL)("APPLICATION" "OCTET-STREAM" NIL NIL NIL "BASE64" 512 NIL ("ATTACHMENT" ("FILENAME" "data.bin"))) "MIXED" ("BOUNDARY" "m1") NIL NIL)';
    const root = parseBodyStructure(atoms(wire)[0]!)!;
    expect(root.mimeType).toBe('multipart/mixed');
    expect(root.children.map((c) => c.mimeType)).toEqual(['multipart/alternative', 'application/octet-stream']);
    const alternative = root.children[0]!;
    expect(alternative.children.map((c) => c.partNumber)).toEqual(['1.1', '1.2']);
    expect(root.children[1]!.partNumber).toBe('2');
    expect(flattenBodyParts(root).map((p) => p.partNumber)).toEqual(['', '1', '1.1', '1.2', '2']);
  });

  it('nests message/rfc822 bodies under <part>.1', () => {
    // RFC 3501 body-type-msg: envelope at [6], embedded body at [7], size, lines
    const wire = '("MESSAGE" "RFC822" NIL NIL NIL "7BIT" ("Thu, 05 Feb 2026 10:00:00 +0000" "Forwarded" NIL NIL NIL NIL NIL NIL NIL NIL) ("TEXT" "PLAIN" ("CHARSET" "utf-8") NIL NIL "7BIT" 24 1) 4096 80)';
    const part = parseBodyStructure(atoms(wire)[0]!)!;
    expect(part.mimeType).toBe('message/rfc822');
    expect(part.children).toHaveLength(1);
    expect(part.children[0]!.partNumber).toBe('1');
    expect(part.children[0]!.mimeType).toBe('text/plain');
  });

  it('locates text/html/attachment parts through the helpers', () => {
    const wire = '((("TEXT" "PLAIN" ("CHARSET" "utf-8") NIL NIL "BASE64" 40 1)("TEXT" "HTML" ("CHARSET" "utf-8") NIL NIL "BASE64" 60 2) "ALTERNATIVE" ("BOUNDARY" "a1") NIL NIL)("APPLICATION" "PDF" NIL NIL NIL "BASE64" 512 NIL ("ATTACHMENT" ("FILENAME" "report.pdf"))) "MIXED" ("BOUNDARY" "m1") NIL NIL)';
    const root = parseBodyStructure(atoms(wire)[0]!)!;
    expect(findFirstTextPart(root)!.partNumber).toBe('1.1');
    expect(findHtmlPart(root)!.partNumber).toBe('1.2');
    const attachments = attachmentParts(root);
    expect(attachments).toHaveLength(1);
    expect(attachments[0]!.filename).toBe('report.pdf');
    expect(findPartByNumber(root, '2')!.mimeType).toBe('application/pdf');
    expect(findPartByNumber(root, '9.9')).toBeNull();
    // describe renders a readable outline
    const outline = describeBodyStructure(root);
    expect(outline).toContain('multipart/mixed');
    expect(outline).toContain('[1.1] text/plain');
    expect(outline).toContain('report.pdf');
  });

  it('returns null on non-list atoms', () => {
    expect(parseBodyStructure('PLAIN')).toBeNull();
    expect(parseBodyStructure([])).toBeNull();
  });
});

describe('IMAP IDLE push', () => {
  /** A minimal INBOX with one message. */
  function idleServer(): ScriptedImapServer {
    const raw = buildRfc2822({ from: 'a@example.com', to: ['b@example.com'], subject: 'Idle seed', text: 'seed body', at: Date.UTC(2026, 1, 5, 9, 0, 0) }).raw;
    return new ScriptedImapServer({ INBOX: [{ uid: 201, flags: [], internalDate: '05-Feb-2026 09:00:00 +0000', raw }] });
  }

  async function connectedClient(server: ScriptedImapServer): Promise<ImapClient> {
    const client = new ImapClient({ host: 'h', port: 143, user: 'u', password: 'p', dialer: server.dialer(), greetingTimeoutMs: 2000 });
    await client.connect();
    await client.select('INBOX');
    return client;
  }

  it('wakes on a pushed EXISTS event and terminates with DONE', async () => {
    const server = idleServer();
    const client = await connectedClient(server);

    const seen: ImapIdleEvent[] = [];
    const idlePromise = client.idle((event) => seen.push(event), { timeoutMs: 5000 });
    // wait for the IDLE session to be entered, then push a delivery
    await waitFor(() => server.mailboxes.get('INBOX')!.subscribers.size === 1);
    const before = server.mailboxes.get('INBOX')!.messages.length;
    server.deliver('INBOX', {
      flags: [],
      internalDate: '06-Feb-2026 09:00:00 +0000',
      raw: buildRfc2822({ from: 'c@example.com', to: ['b@example.com'], subject: 'Pushed while idling', text: 'pushed body', at: Date.UTC(2026, 1, 6, 9, 0, 0) }).raw,
    });
    expect(server.mailboxes.get('INBOX')!.messages.length).toBe(before + 1);

    const events = await idlePromise;
    expect(seen).toEqual(events);
    expect(events[0]).toEqual({ kind: 'exists', count: 2 });
    // the client sent DONE to leave IDLE and the server confirmed
    expect(server.dialogue).toContain('C: DONE');
    expect(client.connected).toBe(true);
  });

  it('wakes on timeout when no push arrives', async () => {
    const server = idleServer();
    const client = await connectedClient(server);
    const events = await client.idle(() => undefined, { timeoutMs: 30 });
    expect(events).toEqual([]);
    expect(server.dialogue).toContain('C: DONE');
  });

  it('re-enters IDLE through the push loop and runs the wake callback', async () => {
    const server = idleServer();
    const client = await connectedClient(server);
    const wakeSignal = new AbortController();

    const loopPromise = client.idleLoop(
      async (events) => {
        expect(events[0]!.kind).toBe('exists');
        wakeSignal.abort();
      },
      { idleTimeoutMs: 5000, signal: wakeSignal.signal },
    );
    await waitFor(() => server.mailboxes.get('INBOX')!.subscribers.size === 1);
    server.deliver('INBOX', {
      flags: [],
      internalDate: '06-Feb-2026 10:00:00 +0000',
      raw: buildRfc2822({ from: 'd@example.com', to: ['b@example.com'], subject: 'Loop wake', text: 'loop body', at: Date.UTC(2026, 1, 6, 10, 0, 0) }).raw,
    });
    await loopPromise;
    expect(wakeSignal.signal.aborted).toBe(true);
  }, 10_000);
});
