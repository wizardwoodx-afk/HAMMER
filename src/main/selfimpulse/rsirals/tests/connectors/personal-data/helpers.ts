/**
 * Shared offline harness for the personal DATA connector specs: a routing
 * fake for the data-core HttpFetch port (with the REAL error semantics of
 * RestJsonClient: 401 → forced-refresh retry, 429 → ConnectorRateLimitError,
 * non-2xx → ConnectorPlatformError), a real in-memory IMAP4rev1 server
 * (LOGIN/SELECT/UID SEARCH/UID FETCH with ENVELOPE+BODYSTRUCTURE+literals/UID
 * STORE/APPEND/NOOP/EXPUNGE/IDLE with push), a scripted SMTP server capturing
 * the full dialogue, and a REAL safety bundle (PolicyEngine + hash-chained
 * audit log + core EventBus) threaded into every connector context.
 */
import { expect } from 'vitest';
import type { HttpCall, HttpResult } from '../../../src/connectors/personal/data-core/http.js';
import type { ConnectorContext, ConnectorEvent, AuthProvider } from '../../../src/connectors/core/ports.js';
import { BotTokenProvider } from '../../../src/connectors/core/auth/bot-token.js';
import { ConnectorPolicyDeniedError, ConnectorPlatformError, ConnectorRateLimitError } from '../../../src/connectors/core/errors/index.js';
import { PolicyEngine } from '../../../src/safety/policy/engine.js';
import type { PolicyDocument } from '../../../src/safety/policy/dsl.js';
import { HashChainedAuditLog, MemoryAppendSink } from '../../../src/safety/audit/audit-log.js';
import { EventBus } from '../../../src/core/eventbus/bus.js';
import { CONNECTOR_TOPICS } from '../../../src/connectors/core/schemas/events.js';
import { ManualClock } from '../../../src/connectors/personal/connector-base.js';
import { MemoryCursorStore } from '../../../src/connectors/core/connection/cursor.js';
import type { ImapSocket, ImapSocketDialer } from '../../../src/connectors/personal/email-imap/imap-client.js';
import type { SmtpSocket, SmtpSocketDialer } from '../../../src/connectors/personal/email-imap/smtp.js';
import { parseRfc2822Message, type MimePart, type ParsedEmail } from '../../../src/connectors/personal/gmail/mime.js';

/* ------------------------------------------------------------------ */
/* HTTP fake (data-core HttpFetch port)                                 */
/* ------------------------------------------------------------------ */

/** One scripted HTTP response. */
export interface ScriptedHttp {
  status?: number;
  headers?: Record<string, string>;
  json?: unknown;
  /** Binary body (wins over json). */
  body?: Uint8Array;
}

/** A registered HTTP route. */
export interface HttpRoute {
  method: string;
  /** Exact pathname, or `path*` for prefix matching (query ignored). */
  match: string;
  respond: (call: ParsedHttpCall, nth: number) => ScriptedHttp | Promise<ScriptedHttp>;
}

/** One recorded + parsed HTTP call. */
export interface ParsedHttpCall {
  method: string;
  url: URL;
  headers: Record<string, string>;
  /** String body (JSON parsed when possible). */
  body: unknown;
  signal?: AbortSignal;
}

/**
 * FakeDataHttp — routes every data-core fetch offline. Registered routes win
 * in reverse order; unmatched requests return 404 (fail-closed like the real
 * client). 429/401/non-2xx are mapped by the REAL RestJsonClient, so specs
 * exercise the production error path end-to-end.
 */
export class FakeDataHttp {
  readonly requests: ParsedHttpCall[] = [];
  private readonly routes: HttpRoute[] = [];
  private readonly counts = new Map<string, number>();

  /** Register a route (later registrations win). */
  route(method: string, match: string, respond: HttpRoute['respond']): this {
    this.routes.unshift({ method, match, respond });
    return this;
  }

  /** Static JSON response. */
  stub(method: string, match: string, json: unknown, headers?: Record<string, string>): this {
    return this.route(method, match, () => ({ json, headers }));
  }

  /** Requests recorded for a method+path (exact or prefix with `*`). */
  recorded(method: string, match: string): ParsedHttpCall[] {
    return this.requests.filter((c) => c.method === method && this.matches(match, c.url.pathname));
  }

  /** Parsed JSON bodies for a route. */
  bodies(method: string, match: string): unknown[] {
    return this.recorded(method, match).map((c) => c.body);
  }

  async call(call: HttpCall): Promise<HttpResult> {
    const url = new URL(call.url);
    const parsed: ParsedHttpCall = {
      method: call.method,
      url,
      headers: call.headers ?? {},
      body: typeof call.body === 'string' ? parseJsonOrText(call.body) : call.body,
      signal: call.signal,
    };
    this.requests.push(parsed);
    const key = `${call.method} ${url.pathname}`;
    const nth = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, nth);
    const responder = this.routes.find((r) => r.method === call.method && this.matches(r.match, url.pathname));
    const response: ScriptedHttp = responder ? await responder.respond(parsed, nth) : { status: 404, json: { error: 'no scripted route' } };
    return {
      status: response.status ?? 200,
      headers: response.headers ?? {},
      body: response.body ?? new TextEncoder().encode(JSON.stringify(response.json ?? {})),
    };
  }

  private matches(match: string, pathname: string): boolean {
    if (match.endsWith('*')) return pathname.startsWith(match.slice(0, -1));
    return match === pathname;
  }
}

/** Parse a string body as JSON when possible. */
function parseJsonOrText(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/* ------------------------------------------------------------------ */
/* Safety + context harness                                            */
/* ------------------------------------------------------------------ */

/** Allow every connector tool-call action. */
export const ALLOW_ALL_POLICY: PolicyDocument = {
  policyId: 'data-spec-allow-connector-actions',
  version: 1,
  defaultEffect: 'deny',
  rules: [
    { id: 'allow-connector-actions', description: 'data specs allow connector tool calls', effect: 'allow', scope: { kinds: ['tool-call'] }, priority: 10 },
  ],
};

/** Deny a named action pattern (e.g. 'connector.*.deleteFile'). */
export function denyPolicy(name: string): PolicyDocument {
  return {
    policyId: `data-spec-deny-${name.replace(/[^a-z]/gi, '-')}`,
    version: 1,
    defaultEffect: 'deny',
    rules: [
      { id: `deny-${name}`, description: `deny ${name}`, effect: 'deny', scope: { kinds: ['tool-call'], names: [name] }, priority: 20 },
    ],
  };
}

/** Everything the safety config record carries. */
export interface DataSafetyHarness {
  policy: PolicyDocument;
  sink: MemoryAppendSink;
  audit: HashChainedAuditLog;
  bus: EventBus;
  busEvents: Array<{ topic: string; payload: Record<string, unknown> }>;
  ports: Record<string, unknown>;
}

/** Build the recording safety bundle (REAL policy engine + audit + bus). */
export function dataSafetyHarness(policy: PolicyDocument = ALLOW_ALL_POLICY): DataSafetyHarness {
  const sink = new MemoryAppendSink();
  const audit = new HashChainedAuditLog({ secret: 'data-connector-test-secret', anchorEvery: 10_000 }, sink);
  const bus = new EventBus({ now: () => 1_700_000_000_000 });
  const busEvents: Array<{ topic: string; payload: Record<string, unknown> }> = [];
  for (const topic of Object.values(CONNECTOR_TOPICS)) {
    bus.subscribe(topic, (env) => {
      busEvents.push({ topic: env.topic, payload: env.payload as Record<string, unknown> });
    });
  }
  return { policy, sink, audit, bus, busEvents, ports: { policyGate: new PolicyEngine(policy), auditSink: audit, bus } };
}

/** Parsed audit lines in append order. */
export async function auditLinesOf(harness: DataSafetyHarness): Promise<Array<Record<string, unknown>>> {
  const raw = await harness.sink.readFrom(0);
  return raw.map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** Audit lines for one connector action name. */
export async function auditFor(harness: DataSafetyHarness, action: string): Promise<Array<Record<string, unknown>>> {
  const lines = await auditLinesOf(harness);
  return lines.filter((line) => (line['action'] as { name?: string } | undefined)?.name === action);
}

/** Everything a data-connector spec threads into the constructor. */
export interface DataHarness {
  ctx: ConnectorContext;
  auth: AuthProvider;
  events: ConnectorEvent[];
  safety: DataSafetyHarness;
  clock: ManualClock;
  cursors: MemoryCursorStore;
}

/** Build a ConnectorContext for a data platform with safety + clock wiring. */
export function dataHarness(
  platform: string,
  config: Record<string, unknown>,
  opts: { safety?: DataSafetyHarness; clock?: ManualClock; auth?: AuthProvider } = {},
): DataHarness {
  const clock = opts.clock ?? new ManualClock(1_700_000_000_000);
  const safety = opts.safety ?? dataSafetyHarness();
  const auth = opts.auth ?? new BotTokenProvider({ providerId: `bot:${platform}`, platformId: platform, token: `tok-${platform}` });
  const events: ConnectorEvent[] = [];
  const ctx: ConnectorContext = {
    instanceId: `${platform}:personal:1`,
    auth,
    config: { ...config, safety: safety.ports, clock },
    emit: (event) => {
      events.push(event);
    },
  };
  return { ctx, auth, events, safety, clock, cursors: new MemoryCursorStore() };
}

/* ------------------------------------------------------------------ */
/* Scripted IMAP server                                                */
/* ------------------------------------------------------------------ */

/** One stored message (raw RFC 2822 + flags). */
export interface ScriptedMail {
  uid: number;
  flags: string[];
  internalDate: string;
  raw: string;
}

/** A mailbox inside the scripted server. */
export interface ScriptedMailbox {
  uidValidity: number;
  uidNext: number;
  messages: ScriptedMail[];
  subscribers: Set<ScriptedImapSocket>;
}

/**
 * ScriptedImapServer — a small in-memory IMAP4rev1 server: greeting, LOGIN,
 * LIST, SELECT/EXAMINE (EXISTS/RECENT/UIDVALIDITY/UIDNEXT folding), NOOP, UID
 * SEARCH ALL, UID FETCH (ENVELOPE + BODYSTRUCTURE + BODY[n] literals rendered
 * from the raw messages), UID STORE, APPEND (literal protocol), EXPUNGE, and
 * IDLE (push EXISTS on deliver). Wire text is real IMAP — the specs exercise
 * the production parser end-to-end.
 */
export class ScriptedImapServer {
  readonly mailboxes = new Map<string, ScriptedMailbox>();
  readonly dialogue: string[] = [];
  authOk = true;
  tlsUpgraded = false;

  constructor(mailboxes: Record<string, ScriptedMail[]> = { INBOX: [] }) {
    for (const [name, messages] of Object.entries(mailboxes)) {
      const maxUid = messages.reduce((n, m) => Math.max(n, m.uid), 100);
      this.mailboxes.set(name, { uidValidity: 3_857_529_045, uidNext: maxUid + 1, messages: [...messages], subscribers: new Set() });
    }
  }

  /** Dialer handing out sockets bound to this server. */
  dialer(): ImapSocketDialer {
    return async () => {
      const socket = new ScriptedImapSocket(this);
      return socket;
    };
  }

  /** Deliver a new message to a mailbox (pushes EXISTS to IDLE subscribers). */
  deliver(mailbox: string, mail: Omit<ScriptedMail, 'uid'> & { uid?: number }): number {
    const box = this.mailboxes.get(mailbox);
    if (box === undefined) throw new Error(`scripted imap: unknown mailbox '${mailbox}'`);
    const uid = mail.uid ?? box.uidNext++;
    box.messages.push({ ...mail, uid });
    box.messages.sort((a, b) => a.uid - b.uid);
    for (const socket of box.subscribers) {
      socket.push(`* ${box.messages.length} EXISTS\r\n`);
    }
    return uid;
  }

  /** Process one complete client line; returns the response text (may be ''). */
  onClientLine(socket: ScriptedImapSocket, line: string): string {
    this.dialogue.push(`C: ${line}`);
    const tagMatch = /^([A-Za-z0-9.]+)\s+(.*)$/.exec(line.trim());
    if (tagMatch === null) {
      if (line.trim() === 'DONE') return `${socket.idleTag ?? 'A000'} OK IDLE terminated\r\n`;
      return '';
    }
    const tag = tagMatch[1]!;
    const command = tagMatch[2]!;
    if (command === 'DONE') {
      socket.idleTag = null;
      return `${tag} OK IDLE terminated\r\n`;
    }
    const [verb, ...rest] = command.split(/\s+/);
    const upper = (verb ?? '').toUpperCase();
    switch (upper) {
      case 'LOGIN': {
        this.dialogue.push(`S: ${this.authOk ? 'OK' : 'NO'} LOGIN`);
        return this.authOk ? `${tag} OK LOGIN completed\r\n` : `${tag} NO [AUTHENTICATIONFAILED] invalid credentials\r\n`;
      }
      case 'AUTHENTICATE': {
        // XOAUTH2: accept the continuation then OK
        return `+ \r\n${tag} OK AUTHENTICATE completed\r\n`;
      }
      case 'CAPABILITY': {
        return `* CAPABILITY IMAP4rev1 STARTTLS AUTH=PLAIN AUTH=LOGIN IDLE LITERAL+\r\n${tag} OK CAPABILITY completed\r\n`;
      }
      case 'STARTTLS': {
        this.tlsUpgraded = true;
        return `${tag} OK Begin TLS negotiation now\r\n`;
      }
      case 'NOOP':
        return `${tag} OK NOOP completed\r\n`;
      case 'LOGOUT':
        return `* BYE IMAP4rev1 Server logging out\r\n${tag} OK LOGOUT completed\r\n`;
      case 'LIST': {
        const names = [...this.mailboxes.keys()];
        return `${names.map((n, i) => `* LIST (\\HasNoChildren) "/" ${quoteImapString(n)}${i === names.length - 1 ? '' : '\r\n'}`).join('')}\r\n${tag} OK LIST completed\r\n`;
      }
      case 'SELECT':
      case 'EXAMINE': {
        const name = unquoteImapString(rest[0] ?? 'INBOX');
        const box = this.mailboxes.get(name);
        if (box === undefined) return `${tag} NO no such mailbox\r\n`;
        socket.selectedMailbox = name;
        const lines = [
          `* ${box.messages.length} EXISTS\r\n`,
          `* 0 RECENT\r\n`,
          `* OK [UIDVALIDITY ${box.uidValidity}] UIDs valid\r\n`,
          `* OK [UIDNEXT ${box.uidNext}] Predicted next UID\r\n`,
          `* FLAGS (\\Answered \\Flagged \\Deleted \\Seen \\Draft)\r\n`,
          `* OK [PERMANENTFLAGS (\\Deleted \\Seen \\Flagged)] Limited\r\n`,
        ];
        return `${lines.join('')}${tag} OK [READ-WRITE] ${upper} completed\r\n`;
      }
      case 'UID': {
        const sub = (rest[0] ?? '').toUpperCase();
        if (sub === 'SEARCH') {
          const box = this.requireSelected(socket, tag);
          if (box === null) return `${tag} NO no mailbox selected\r\n`;
          const uids = box.messages.map((m) => m.uid);
          return `* SEARCH${uids.length > 0 ? ` ${uids.join(' ')}` : ''}\r\n${tag} OK SEARCH completed\r\n`;
        }
        if (sub === 'FETCH') {
          const box = this.requireSelected(socket, tag);
          if (box === null) return `${tag} NO no mailbox selected\r\n`;
          const set = rest[1] ?? '1:*';
          const uids = uidSetExpand(set, box.messages.map((m) => m.uid));
          const items = rest.slice(2).join(' ');
          const out: string[] = [];
          box.messages.forEach((mail, index) => {
            if (!uids.includes(mail.uid)) return;
            out.push(renderFetchLine(index + 1, mail, items));
          });
          return `${out.join('')}${tag} OK FETCH completed\r\n`;
        }
        if (sub === 'STORE') {
          const box = this.requireSelected(socket, tag);
          if (box === null) return `${tag} NO no mailbox selected\r\n`;
          const set = rest[1] ?? '';
          const action = (rest[2] ?? '').toUpperCase();
          const flags = (rest.slice(3).join(' ') || '').replace(/[()]/g, '').split(/\s+/).filter(Boolean);
          const uids = uidSetExpand(set, box.messages.map((m) => m.uid));
          for (const message of box.messages) {
            if (!uids.includes(message.uid)) continue;
            if (action.startsWith('+')) for (const f of flags) if (!message.flags.includes(f)) message.flags.push(f);
            if (action.startsWith('-')) message.flags = message.flags.filter((f) => !flags.includes(f));
          }
          return `${tag} OK STORE completed\r\n`;
        }
        return `${tag} BAD unknown UID subcommand\r\n`;
      }
      case 'APPEND': {
        socket.appendTag = tag;
        socket.appendMailbox = unquoteImapString(rest[0] ?? '');
        return `+ Ready for literal data\r\n`;
      }
      case 'EXPUNGE': {
        const box = socket.selectedMailbox !== null ? this.mailboxes.get(socket.selectedMailbox) : null;
        if (box !== undefined && box !== null) {
          box.messages = box.messages.filter((m) => !m.flags.includes('\\Deleted'));
        }
        return `${tag} OK EXPUNGE completed\r\n`;
      }
      case 'IDLE': {
        const box = socket.selectedMailbox !== null ? this.mailboxes.get(socket.selectedMailbox) : null;
        if (box !== undefined && box !== null) box.subscribers.add(socket);
        socket.idleTag = tag;
        return `+ idling\r\n`;
      }
      default:
        return `${tag} BAD unknown command\r\n`;
    }
  }

  /** Handle the literal payload of an APPEND in progress. */
  onAppendLiteral(socket: ScriptedImapSocket, bytes: Uint8Array): string {
    const mailboxName = socket.appendMailbox ?? 'INBOX';
    const box = this.mailboxes.get(mailboxName);
    if (box === undefined) return `${socket.appendTag ?? 'A000'} NO no such mailbox\r\n`;
    const uid = box.uidNext++;
    box.messages.push({ uid, flags: ['\\Seen'], internalDate: '06-Feb-2026 09:00:00 +0000', raw: new TextDecoder().decode(bytes) });
    return `${socket.appendTag ?? 'A000'} OK [APPENDUID ${box.uidValidity} ${uid}] APPEND completed\r\n`;
  }

  /** Require a selected mailbox (UID commands). */
  private requireSelected(socket: ScriptedImapSocket, _tag: string): ScriptedMailbox | null {
    void _tag;
    if (socket.selectedMailbox === null) return null;
    return this.mailboxes.get(socket.selectedMailbox) ?? null;
  }
}

/** Quote an IMAP string when needed. */
function quoteImapString(value: string): string {
  return /^[\w./-]+$/.test(value) ? value : `"${value}"`;
}

/** Unquote an IMAP string argument. */
function unquoteImapString(value: string): string {
  if (value.startsWith('"') && value.endsWith('"')) return value.slice(1, -1);
  return value;
}

/** Expand a UID set ("1:3,7" / "101:*") against known UIDs. */
function uidSetExpand(set: string, knownUids: readonly number[]): number[] {
  const out = new Set<number>();
  for (const part of set.split(',')) {
    const range = /^(\d+):(\d+|\*)$/.exec(part.trim());
    if (range === null) {
      const uid = Number(part);
      if (Number.isFinite(uid)) out.add(uid);
      continue;
    }
    const from = Number(range[1]);
    const to = range[2] === '*' ? Number.POSITIVE_INFINITY : Number(range[2]);
    for (const uid of knownUids) {
      if (uid >= from && uid <= to) out.add(uid);
    }
  }
  return [...out];
}

/** Render one `* n FETCH (...)` response line (with literals). */
function renderFetchLine(seq: number, mail: ScriptedMail, items: string): string {
  const email = parseRfc2822Message(mail.raw);
  const parts: string[] = [];
  if (/UID/.test(items)) parts.push(`UID ${mail.uid}`);
  if (/FLAGS/.test(items)) parts.push(`FLAGS (${mail.flags.join(' ')})`);
  if (/INTERNALDATE/.test(items)) parts.push(`INTERNALDATE "${mail.internalDate}"`);
  if (/RFC822\.SIZE/.test(items)) parts.push(`RFC822.SIZE ${new TextEncoder().encode(mail.raw).length}`);
  if (/ENVELOPE/.test(items)) parts.push(`ENVELOPE ${renderEnvelope(email)}`);
  if (/BODYSTRUCTURE/.test(items)) parts.push(`BODYSTRUCTURE ${renderBodyStructure(email.parts)}`);
  const sectionMatch = /BODY(?:\.PEEK)?\[([^\]]*)\]/.exec(items);
  let literal = '';
  if (sectionMatch !== null) {
    const section = sectionMatch[1]!;
    const content = bodySectionBytes(email, section);
    literal = ` BODY[${section}] {${content.length}}\r\n${content}`;
  }
  return `* ${seq} FETCH (${parts.join(' ')}${literal})\r\n`;
}

/** Render an ENVELOPE wire list from a parsed email. */
function renderEnvelope(email: ParsedEmail): string {
  const addr = (list: { name: string | null; email: string }[]): string => {
    if (list.length === 0) return 'NIL';
    // RFC 3501 §7.4.2: address fields are LISTS of address structures
    const entries = list
      .map((a) => {
        const [mailbox, host] = a.email.includes('@') ? (a.email.split('@') as [string, string]) : [a.email, ''];
        const name = a.name !== null ? `"${a.name.replace(/"/g, '')}"` : 'NIL';
        return `(${name} NIL ${mailbox.length > 0 ? `"${mailbox}"` : 'NIL'} ${host.length > 0 ? `"${host}"` : 'NIL'})`;
      })
      .join(' ');
    return `(${entries})`;
  };
  const date = email.headers['date'] ?? '';
  const subject = email.subject.replace(/"/g, '');
  const messageId = email.messageId ?? '';
  const inReplyTo = email.inReplyTo ?? '';
  return `("${date}" "${subject}" ${addr(email.from ? [email.from] : [])} ${addr(email.from ? [email.from] : [])} ${addr(email.from ? [email.from] : [])} ${addr(email.to)} ${addr(email.cc)} ${addr(email.bcc)} ${inReplyTo.length > 0 ? `"${inReplyTo}"` : 'NIL'} "${messageId}")`;
}

/** Render a BODYSTRUCTURE wire list from the parsed MIME part tree. */
function renderBodyStructure(parts: readonly MimePart[]): string {
  const rendered = parts.map((part) => renderBodyPart(part));
  if (rendered.length === 1) return rendered[0]!;
  return `(${rendered.join(' ')} "MIXED" ("BOUNDARY" "b") NIL NIL)`;
}

/** Render one part (leaf or multipart) of a BODYSTRUCTURE. */
function renderBodyPart(part: MimePart): string {
  if (part.children.length > 0) {
    const children = part.children.map(renderBodyPart).join(' ');
    return `(${children} "${part.mimeType.split('/')[1] ?? 'mixed'.toUpperCase()}" ("BOUNDARY" "b") NIL NIL)`;
  }
  const [type, subtype] = part.mimeType.split('/');
  const params = part.charset !== null ? `("CHARSET" "${part.charset}")` : 'NIL';
  const encoding = (part.encoding ?? '7BIT').toUpperCase();
  const size = encodedSize(part);
  const lines = type === 'TEXT' ? Math.max(1, Math.ceil(size / 76)) : 'NIL';
  const ext = part.filename !== null ? ` ("ATTACHMENT" ("FILENAME" "${part.filename}"))` : '';
  return `("${type.toUpperCase()}" "${subtype.toUpperCase()}" ${params} NIL NIL "${encoding}" ${size} ${lines}${ext})`;
}

/** Encoded body size approximation (base64 inflates 4/3). */
function encodedSize(part: MimePart): number {
  const raw = part.bytes.length;
  if (part.encoding === 'base64') return Math.ceil(raw / 3) * 4;
  return raw;
}

/** The wire bytes of one body section (part "1.2" etc.). */
function bodySectionBytes(email: ParsedEmail, section: string): string {
  const flat: MimePart[] = [];
  const walk = (parts: readonly MimePart[]): void => {
    for (const part of parts) {
      flat.push(part);
      walk(part.children);
    }
  };
  walk(email.parts);
  const part = flat.find((p) => p.partPath === section);
  if (part === undefined) return '';
  // the wire carries the ENCODED body — rebuild base64 when that was the encoding
  if (part.encoding === 'base64') {
    return btoa(String.fromCharCode(...part.bytes));
  }
  return part.text;
}

/* ------------------------------------------------------------------ */
/* Scripted IMAP socket                                                */
/* ------------------------------------------------------------------ */

/**
 * ScriptedImapSocket — byte-duplex double for the IMAP client. Pushes the
 * greeting on first onData registration; client writes assemble into lines
 * (literal payloads for APPEND) and the scripted server replies synchronously.
 */
export class ScriptedImapSocket implements ImapSocket {
  private handler: ((chunk: Uint8Array) => void) | null = null;
  private lineBuffer = '';
  private literalExpected = 0;
  private literalBuffer: number[] = [];
  private closedFlag = false;
  readonly server: ScriptedImapServer;
  selectedMailbox: string | null = null;
  idleTag: string | null = null;
  appendTag: string | null = null;
  appendMailbox: string | null = null;

  constructor(server: ScriptedImapServer) {
    this.server = server;
  }

  write(bytes: Uint8Array): void {
    if (this.closedFlag) return;
    let text = new TextDecoder().decode(bytes);
    if (this.literalExpected > 0) {
      for (const b of bytes) this.literalBuffer.push(b);
      if (this.literalBuffer.length < this.literalExpected) return;
      const literal = new Uint8Array(this.literalBuffer.slice(0, this.literalExpected));
      this.literalBuffer = [];
      this.literalExpected = 0;
      // the CRLF the client sends after the literal completes the command
      text = '';
      const reply = this.server.onAppendLiteral(this, literal);
      this.server.dialogue.push(`S: APPEND literal (${literal.length} bytes)`);
      this.push(reply);
      return;
    }
    this.lineBuffer += text;
    for (;;) {
      const crlf = this.lineBuffer.indexOf('\r\n');
      if (crlf === -1) return;
      const line = this.lineBuffer.slice(0, crlf);
      this.lineBuffer = this.lineBuffer.slice(crlf + 2);
      if (/^\S+\s+APPEND\s.*\{(\d+)\}$/.test(line)) {
        this.literalExpected = Number(/^\S+\s+APPEND\s.*\{(\d+)\}$/.exec(line)![1]!);
        this.push(this.server.onClientLine(this, line));
        return; // remaining bytes belong to the literal
      }
      const reply = this.server.onClientLine(this, line);
      if (reply.length > 0) this.push(reply);
    }
  }

  onData(handler: (chunk: Uint8Array) => void): void {
    this.handler = handler;
    if (this.greetingSent !== true) {
      this.greetingSent = true;
      this.push('* OK scripted IMAP4rev1 server ready\r\n');
    }
  }

  private greetingSent = false;

  close(): void {
    this.closedFlag = true;
    this.server.mailboxes.forEach((box) => box.subscribers.delete(this));
  }

  get closed(): boolean {
    return this.closedFlag;
  }

  upgradeTls(): ImapSocket {
    return this; // scripted transport: TLS is a no-op marker
  }

  /** Server → client bytes. */
  push(text: string): void {
    if (this.handler === null || this.closedFlag) return;
    this.handler(new TextEncoder().encode(text));
  }
}

/* ------------------------------------------------------------------ */
/* Scripted SMTP server                                                */
/* ------------------------------------------------------------------ */

/**
 * ScriptedSmtpServer — full SMTP dialogue: 220 greeting, EHLO capabilities,
 * 250s, AUTH LOGIN 334 prompts / AUTH PLAIN 235, MAIL/RCPT 250, DATA 354 +
 * dot-terminated payload capture, QUIT 221. Every exchange is recorded in
 * `dialogue` for assertions.
 */
export class ScriptedSmtpServer {
  readonly dialogue: string[] = [];
  authAttempts: string[] = [];
  receivedMail: Array<{ from: string; recipients: string[]; raw: string }> = [];
  rejectAuth = false;
  requireAuthMethod: 'plain' | 'login' = 'login';

  dialer(): SmtpSocketDialer {
    return async () => new ScriptedSmtpSocket(this);
  }
}

/** Byte-duplex SMTP double. */
export class ScriptedSmtpSocket implements SmtpSocket {
  private handler: ((chunk: Uint8Array) => void) | null = null;
  private lineBuffer = '';
  private closedFlag = false;
  private inData = false;
  private dataBuffer: string[] = [];
  private mailFrom = '';
  private recipients: string[] = [];

  constructor(private readonly server: ScriptedSmtpServer) {}

  write(bytes: Uint8Array): void {
    const text = new TextDecoder().decode(bytes);
    if (this.inData) {
      this.dataBuffer.push(text);
      const all = this.dataBuffer.join('');
      const end = all.indexOf('\r\n.\r\n');
      if (end === -1) return;
      const raw = all.slice(0, end);
      this.inData = false;
      this.dataBuffer = [];
      this.server.receivedMail.push({ from: this.mailFrom, recipients: [...this.recipients], raw });
      this.server.dialogue.push(`C: <message ${raw.length} bytes>`);
      this.push('250 2.0.0 OK: queued as SCRIPTED123\r\n');
      return;
    }
    this.lineBuffer += text;
    for (;;) {
      const crlf = this.lineBuffer.indexOf('\r\n');
      if (crlf === -1) return;
      const line = this.lineBuffer.slice(0, crlf);
      this.lineBuffer = this.lineBuffer.slice(crlf + 2);
      this.reply(line);
    }
  }

  onData(handler: (chunk: Uint8Array) => void): void {
    this.handler = handler;
    if (this.greetingSent !== true) {
      this.greetingSent = true;
      this.push('220 scripted.example.com ESMTP ready\r\n');
    }
  }

  private greetingSent = false;

  close(): void {
    this.closedFlag = true;
  }

  get closed(): boolean {
    return this.closedFlag;
  }

  upgradeTls(): SmtpSocket {
    return this; // scripted transport: STARTTLS marks the dialogue only
  }

  private reply(line: string): void {
    this.server.dialogue.push(`C: ${line}`);
    const push = (text: string): void => {
      this.server.dialogue.push(`S: ${text.split('\r\n')[0]!.trim()}`);
      this.push(`${text}\r\n`);
    };
    if (line.startsWith('EHLO') || line.startsWith('HELO')) {
      push('250-scripted.example.com\r\n250-STARTTLS\r\n250-AUTH PLAIN LOGIN\r\n250 SIZE 35882577');
      return;
    }
    if (line === 'STARTTLS') {
      push('220 2.0.0 Ready to start TLS');
      return;
    }
    if (line.startsWith('AUTH PLAIN ')) {
      this.server.authAttempts.push(`plain:${line.slice('AUTH PLAIN '.length)}`);
      push(this.server.rejectAuth ? '535 5.7.8 Authentication credentials invalid' : '235 2.7.0 Accepted');
      return;
    }
    if (line === 'AUTH LOGIN') {
      this.server.authAttempts.push('login:start');
      push('334 VXNlcm5hbWU6'); // "Username:" base64
      return;
    }
    if (this.server.authAttempts.at(-1) === 'login:start') {
      this.server.authAttempts.push(`login:user:${line}`);
      push('334 UGFzc3dvcmQ6'); // "Password:" base64
      return;
    }
    if (this.server.authAttempts.at(-1)?.startsWith('login:user:')) {
      this.server.authAttempts.push(`login:pass:${line}`);
      push(this.server.rejectAuth ? '535 5.7.8 Authentication credentials invalid' : '235 2.7.0 Accepted');
      return;
    }
    if (line.startsWith('MAIL FROM:')) {
      this.mailFrom = line;
      push('250 2.1.0 Ok');
      return;
    }
    if (line.startsWith('RCPT TO:')) {
      this.recipients.push(line);
      push('250 2.1.5 Ok');
      return;
    }
    if (line === 'DATA') {
      this.inData = true;
      push('354 End data with <CR><LF>.<CR><LF>');
      return;
    }
    if (line === 'QUIT') {
      push('221 2.0.0 Bye');
      return;
    }
    if (line === 'NOOP' || line === 'RSET') {
      push('250 2.0.0 Ok');
      return;
    }
    push('250 2.0.0 Ok');
  }

  private push(text: string): void {
    this.handler?.(new TextEncoder().encode(text));
  }
}

/* ------------------------------------------------------------------ */
/* misc                                                                */
/* ------------------------------------------------------------------ */

/** Assert a promise rejects with the given error class + substring. */
export async function expectRejection(promise: Promise<unknown>, errorClass: abstract new (...args: never[]) => Error, messagePart?: string): Promise<Error> {
  try {
    await promise;
  } catch (e) {
    expect(e).toBeInstanceOf(errorClass);
    if (messagePart !== undefined) {
      expect((e as Error).message).toContain(messagePart);
    }
    return e as Error;
  }
  throw new Error(`expected rejection with ${errorClass.name}`);
}

/** Re-export the policy-denied error for spec ergonomics. */
export { ConnectorPolicyDeniedError, ConnectorPlatformError, ConnectorRateLimitError };

/* ------------------------------------------------------------------ */
/* sync-loop determinism                                               */
/* ------------------------------------------------------------------ */

/**
 * A clock whose `sleep` never resolves: BaseDataConnector's background sync
 * loop runs at most ONE sync after connect() and then parks forever, so specs
 * drive additional syncs explicitly through `syncOnce()` deterministically.
 */
export function frozenClock(base = 1_700_000_000_000): { now(): number; sleep(): Promise<void> } {
  return { now: () => base, sleep: () => new Promise<void>(() => undefined) };
}

/** Freeze the background sync loop of a built data harness context. */
export function freezeSyncLoop(harness: DataHarness): void {
  (harness.ctx.config as Record<string, unknown>)['clock'] = frozenClock();
}

/** Poll an (async) condition until true; fails the test after `tries`. */
export async function waitFor(cond: () => boolean | Promise<boolean>, tries = 200): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (await cond()) return;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw new Error('waitFor: condition never became true');
}
