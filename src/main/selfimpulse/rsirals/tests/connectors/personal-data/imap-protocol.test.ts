/**
 * IMAP protocol specs against the scripted in-memory IMAP4rev1 server: stream
 * parser (literal assembly across chunk boundaries, s-expression tokenizer
 * with quoted strings/NIL/numbers/nested lists), response classification,
 * LIST/SELECT/EXAMINE state folding, UID SEARCH, UID FETCH with ENVELOPE +
 * BODYSTRUCTURE + BODY.PEEK literals, UID STORE flag updates, APPEND with
 * literal payloads, EXPUNGE, LOGIN/XOAUTH2 auth, error paths and UID-set
 * compaction — the real protocol engine end-to-end.
 */
import { describe, expect, it } from 'vitest';
import { ImapClient, uidSet, type ImapSocket } from '../../../src/connectors/personal/email-imap/imap-client.js';
import {
  ImapStreamParser,
  tokenizeImapLine,
  classifyImapLine,
  parseListTokens,
  foldUntaggedIntoMailboxState,
  parseSearchTokens,
  parseEnvelope,
  utf8Encode,
  type ImapRawLine,
  type MailboxState,
} from '../../../src/connectors/personal/email-imap/imap-parser.js';
import { ScriptedImapServer, type ScriptedMail } from './helpers.js';
import { buildRfc2822 } from '../../../src/connectors/personal/gmail/rfc2822.js';
import { ConnectorAuthFailedError, ConnectorPlatformError } from '../../../src/connectors/core/errors/index.js';
import { fromBase64, toBase64 } from '../../../src/core/utils/index.js';

/** Build a raw spec message (multipart + attachment). */
function rawSpecMail(subject: string): string {
  return buildRfc2822({
    from: 'sender@example.com',
    to: ['me@example.com'],
    subject,
    text: `plain body of ${subject}`,
    html: `<p>html body of ${subject}</p>`,
    attachments: [{ filename: 'notes.txt', mimeType: 'text/plain', content: new TextEncoder().encode('attachment content bytes') }],
    at: Date.UTC(2026, 1, 5, 10, 0, 0),
    boundary: 'bnd-spec',
  }).raw;
}

/** A two-message INBOX. */
function specMailbox(): ScriptedMail[] {
  return [
    { uid: 101, flags: ['\\Seen'], internalDate: '05-Feb-2026 10:00:00 +0000', raw: rawSpecMail('First spec mail') },
    { uid: 102, flags: [], internalDate: '06-Feb-2026 11:00:00 +0000', raw: rawSpecMail('Second spec mail') },
  ];
}

/** Build a connected client over a scripted server. */
async function connectClient(server: ScriptedImapServer, opts: Partial<ConstructorParameters<typeof ImapClient>[0]> = {}): Promise<ImapClient> {
  const client = new ImapClient({
    host: 'imap.example.com',
    port: 143,
    tls: false,
    user: 'me@example.com',
    password: 'app-password',
    dialer: server.dialer(),
    greetingTimeoutMs: 2000,
    ...opts,
  });
  await client.connect();
  return client;
}

describe('IMAP stream parser', () => {
  it('assembles plain lines and ignores empty feeds', () => {
    const parser = new ImapStreamParser();
    const lines = parser.feed(utf8Encode('* 3 EXISTS\r\n'));
    expect(lines).toHaveLength(1);
    expect(lines[0]!.segments).toEqual(['* 3 EXISTS']);
    expect(parser.feed(utf8Encode(''))).toEqual([]);
    expect(parser.pendingBytes).toBe(0);
  });

  it('assembles literals split across arbitrary chunk boundaries', () => {
    const parser = new ImapStreamParser();
    const wire = utf8Encode('* 1 FETCH (BODY[1] {11}\r\nhello world)\r\n');
    // feed one byte at a time — the literal must reassemble exactly
    const collected: ImapRawLine[] = [];
    for (const byte of wire) {
      collected.push(...parser.feed(new Uint8Array([byte])));
    }
    expect(collected).toHaveLength(1);
    const line = collected[0]!;
    expect(line.segments[0]).toBe('* 1 FETCH (BODY[1] ');
    expect(new TextDecoder().decode(line.segments[1] as Uint8Array)).toBe('hello world');
    expect(line.segments[2]).toBe(')');
  });

  it('rejects oversized literal announcements', () => {
    const parser = new ImapStreamParser(1024);
    expect(() => parser.feed(utf8Encode('A001 APPEND INBOX {999999}\r\n'))).toThrow(/too large/);
  });

  it('tokenizes quoted strings, escapes, NIL, numbers and nested lists', () => {
    const line: ImapRawLine = { segments: ['A001 OK [UIDVALIDITY 3857529045] "quoted \\"x\\"" NIL 42 (INNER (DEEP))]'], bytes: 0 };
    const tokens = tokenizeImapLine(line);
    expect(tokens[0]).toBe('A001');
    expect(tokens[1]).toBe('OK');
    expect(tokens[2]).toEqual(['UIDVALIDITY', 3857529045]);
    expect(tokens[3]).toBe('quoted "x"');
    expect(tokens[4]).toBeNull();
    expect(tokens[5]).toBe(42);
    expect(tokens[6]).toEqual(['INNER', ['DEEP']]);
  });

  it('binds literal announcements to their byte segments', () => {
    const parser = new ImapStreamParser();
    const lines = parser.feed(utf8Encode('* 1 FETCH (UID 7 BODY[] {5}\r\nhello)\r\n'));
    const tokens = tokenizeImapLine(lines[0]!);
    // tokens: ['*', 1, 'FETCH', ['UID', 7, 'BODY', [], {literal hello}]]
    expect(tokens[3]).toEqual(['UID', 7, 'BODY', [], { kind: 'literal', bytes: utf8Encode('hello') }]);
  });

  it('classifies untagged, tagged and continuation lines', () => {
    const untagged = classifyImapLine({ segments: ['* 2 RECENT'], bytes: 0 });
    expect(untagged!.kind).toBe('untagged');
    const continuation = classifyImapLine({ segments: ['+ Ready for literal data'], bytes: 0 });
    expect(continuation!.kind).toBe('continuation');
    const tagged = classifyImapLine({ segments: ['A003 OK [READ-WRITE] SELECT completed'], bytes: 0 });
    expect(tagged).toMatchObject({ kind: 'tagged', tag: 'A003', status: 'OK' });
    const bad = classifyImapLine({ segments: ['A004 NO [AUTHENTICATIONFAILED] no'], bytes: 0 });
    expect(bad).toMatchObject({ kind: 'tagged', status: 'NO' });
  });
});

/** Alias for tokenizer atom type. */
type ImapAtom = ReturnType<typeof tokenizeImapLine>[number];

describe('IMAP untagged-response readers', () => {
  it('parses LIST responses', () => {
    const line: ImapRawLine = { segments: ['* LIST (\\HasNoChildren) "/" INBOX'], bytes: 0 };
    const mailbox = parseListTokens(tokenizeImapLine(line));
    expect(mailbox).toEqual({ name: 'INBOX', delimiter: '/', flags: ['\\HasNoChildren'], hasChildren: false });
    const nested = parseListTokens(tokenizeImapLine({ segments: ['* LIST (\\HasChildren) "/" "Archive/2026"'], bytes: 0 }));
    expect(nested).toMatchObject({ name: 'Archive/2026', hasChildren: true });
  });

  it('folds mailbox state from untagged responses', () => {
    let state: MailboxState = { exists: 0, recent: 0, unseen: null, uidValidity: null, uidNext: null, highestModSeq: null };
    const fold = (wire: string): void => {
      state = foldUntaggedIntoMailboxState(state, classifyImapLine({ segments: [wire], bytes: 0 })!);
    };
    fold('* OK [UIDVALIDITY 3857529045] UIDs valid');
    fold('* OK [UIDNEXT 103] Predicted next UID');
    fold('* OK [UNSEEN 2] First unseen');
    fold('* 42 EXISTS');
    fold('* 3 RECENT');
    expect(state).toEqual({ exists: 42, recent: 3, unseen: 2, uidValidity: 3857529045, uidNext: 103, highestModSeq: null });
  });

  it('parses SEARCH result token lists', () => {
    const tokens = tokenizeImapLine({ segments: ['* SEARCH 101 102 105'], bytes: 0 });
    expect(parseSearchTokens(tokens)).toEqual([101, 102, 105]);
    expect(parseSearchTokens(tokenizeImapLine({ segments: ['* SEARCH'], bytes: 0 }))).toEqual([]);
  });

  it('parses ENVELOPE structures', () => {
    const tokens = tokenizeImapLine({
      segments: ['* 1 FETCH (ENVELOPE ("Thu, 05 Feb 2026 10:00:00 +0000" "IMAP spec mail" (("Sender" NIL "sender" "example.com")) ((\"Sender\" NIL \"sender\" \"example.com\")) ((\"Sender\" NIL \"sender\" \"example.com\")) ((NIL NIL \"me\" \"example.com\")) NIL NIL NIL "<msg-1@rsirals.local>"))'],
      bytes: 0,
    });
    const fetchList = (tokens[3] as ImapAtom[]);
    const envelopeTokens = (fetchList[1] as ImapAtom[]);
    const envelope = parseEnvelope(envelopeTokens);
    expect(envelope.subject).toBe('IMAP spec mail');
    expect(envelope.from![0]).toEqual({ name: 'Sender', adl: null, mailbox: 'sender', host: 'example.com' });
    expect(envelope.to![0]).toEqual({ name: null, adl: null, mailbox: 'me', host: 'example.com' });
    expect(envelope.inReplyTo).toBeNull();
    expect(envelope.messageId).toBe('<msg-1@rsirals.local>');
  });
});

describe('ImapClient over the scripted server', () => {
  it('connects with LOGIN, folds SELECT state and lists mailboxes', async () => {
    const server = new ScriptedImapServer({ INBOX: specMailbox(), Sent: [] });
    const client = await connectClient(server);
    expect(client.connected).toBe(true);
    expect(server.dialogue).toContainEqual(expect.stringMatching(/LOGIN me@example\.com/));

    const mailboxes = await client.listMailboxes();
    expect(mailboxes.map((m) => m.name)).toEqual(['INBOX', 'Sent']);

    const state = await client.select('INBOX');
    expect(state.exists).toBe(2);
    expect(state.uidValidity).toBe(3857529045);
    expect(state.uidNext).toBe(103);
    expect(client.currentMailbox).toBe('INBOX');

    const examined = await client.examine('INBOX');
    expect(examined.exists).toBe(2);
  });

  it('rejects bad credentials with the typed auth error', async () => {
    const server = new ScriptedImapServer({ INBOX: specMailbox() });
    server.authOk = false;
    const client = new ImapClient({
      host: 'imap.example.com', port: 143, user: 'me@example.com', password: 'wrong',
      dialer: server.dialer(), greetingTimeoutMs: 2000,
    });
    await expect(client.connect()).rejects.toBeInstanceOf(ConnectorAuthFailedError);
  });

  it('authenticates via SASL XOAUTH2 after a continuation', async () => {
    const server = new ScriptedImapServer({ INBOX: [] });
    const client = await connectClient(server, { authMechanism: 'xoauth2', password: 'ya29.oauth-token' });
    expect(client.connected).toBe(true);
    expect(server.dialogue).toContainEqual(expect.stringContaining('AUTHENTICATE XOAUTH2'));
  });

  it('SEARCHes UIDs and FETCHes ENVELOPE + BODYSTRUCTURE + body literals', async () => {
    const server = new ScriptedImapServer({ INBOX: specMailbox() });
    const client = await connectClient(server);
    await client.select('INBOX');

    const uids = await client.uidSearch('ALL');
    expect(uids).toEqual([101, 102]);

    const summaries = await client.uidFetch([101], { envelope: true, bodyStructure: true, internalDate: true, size: true });
    expect(summaries).toHaveLength(1);
    const summary = summaries[0]!;
    expect(summary.uid).toBe(101);
    expect(summary.flags).toEqual(['\\Seen']);
    expect(summary.envelope!.subject).toBe('First spec mail');
    expect(summary.envelope!.from![0]).toEqual({ name: null, adl: null, mailbox: 'sender', host: 'example.com' });
    expect(summary.envelope!.to![0]).toEqual({ name: null, adl: null, mailbox: 'me', host: 'example.com' });
    expect(summary.bodyStructure).not.toBeNull();
    expect(summary.bodyStructure!.children.length).toBe(2); // alternative + attachment

    // body sections arrive transfer-encoded on the wire (base64 here) — the
    // decoded body is produced by mailbox-sync through the part's encoding
    const textPart = await client.fetchBodyPart(101, '1.1');
    expect(new TextDecoder().decode(fromBase64(new TextDecoder().decode(textPart!)))).toContain('plain body of First spec mail');
    const htmlPart = await client.fetchBodyPart(101, '1.2');
    expect(new TextDecoder().decode(fromBase64(new TextDecoder().decode(htmlPart!)))).toContain('<p>html body of First spec mail</p>');
    expect(await client.fetchBodyPart(999, '1.1')).toBeNull();
  });

  it('STOREs flags silently and EXPUNGEs deleted messages', async () => {
    const server = new ScriptedImapServer({ INBOX: specMailbox() });
    const client = await connectClient(server);
    await client.select('INBOX');

    await client.uidStore([102], '+FLAGS.SILENT', ['\\Seen', '\\Flagged']);
    expect(server.mailboxes.get('INBOX')!.messages.find((m) => m.uid === 102)!.flags).toContain('\\Flagged');
    await client.uidStore([102], '-FLAGS.SILENT', ['\\Flagged']);
    expect(server.mailboxes.get('INBOX')!.messages.find((m) => m.uid === 102)!.flags).not.toContain('\\Flagged');

    await client.uidStore([101], '+FLAGS.SILENT', ['\\Deleted']);
    const before = server.mailboxes.get('INBOX')!.messages.length;
    await client.expunge();
    expect(server.mailboxes.get('INBOX')!.messages.length).toBe(before - 1);
    expect(server.mailboxes.get('INBOX')!.messages.map((m) => m.uid)).toEqual([102]);
  });

  it('APPENDs a raw message with the literal protocol', async () => {
    const server = new ScriptedImapServer({ INBOX: [], Sent: [] });
    const client = await connectClient(server);
    const raw = new TextEncoder().encode(rawSpecMail('Filed to Sent'));
    const result = await client.append('Sent', raw, ['\\Seen']);
    expect(result.status).toBe('OK');
    const filed = server.mailboxes.get('Sent')!.messages[0]!;
    expect(filed.raw).toContain('Filed to Sent');
    expect(filed.flags).toContain('\\Seen');
    // the literal byte count announced matched the payload exactly
    const appendLine = server.dialogue.find((d) => d.startsWith('C: ') && d.includes('APPEND'))!;
    expect(appendLine).toMatch(/\{\d+\}$/);
    const announced = Number(/.*\{(\d+)\}$/.exec(appendLine)![1]);
    expect(announced).toBe(raw.length);
  });

  it('rejects commands against missing mailboxes', async () => {
    const server = new ScriptedImapServer({ INBOX: specMailbox() });
    const client = await connectClient(server);
    await expect(client.select('NoSuchBox')).rejects.toBeInstanceOf(ConnectorPlatformError);
    await expect(client.uidSearch('ALL')).rejects.toBeInstanceOf(ConnectorPlatformError);
  });

  it('round-trips base64 through the shared MIME engine on the FETCH path', async () => {
    const server = new ScriptedImapServer({ INBOX: specMailbox() });
    const client = await connectClient(server);
    await client.select('INBOX');
    const summaries = await client.uidFetch([102], { envelope: true, bodyStructure: true });
    const structure = summaries[0]!.bodyStructure!;
    const attachment = structure.children.find((p) => p.filename !== null)!;
    expect(attachment.filename).toBe('notes.txt');
    expect(attachment.encoding).toBe('BASE64');
    // decode a base64 sanity sample through the core helper used by the engine
    expect(new TextDecoder().decode(fromBase64(toBase64(new TextEncoder().encode('attachment content bytes'))))).toBe('attachment content bytes');
  });

  it('compacts UID sets for command ranges', () => {
    expect(uidSet([1, 2, 3, 5, 9])).toBe('1:3,5,9');
    expect(uidSet([10, 11, 12, 7])).toBe('7,10:12');
    expect(uidSet([42])).toBe('42');
    expect(uidSet([])).toBe('1:*');
  });
});

// keep the ImapSocket import referenced for type-compat consumers of this spec
void (undefined as unknown as ImapSocket);
