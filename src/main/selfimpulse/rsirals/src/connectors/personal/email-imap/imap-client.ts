/**
 * IMAP4rev1 client (RFC 3501) over a raw byte-socket port: greeting +
 * LOGIN/AUTHENTICATE XOAUTH2 (optionally after STARTTLS), LIST, SELECT/EXAMINE
 * (with mailbox-state folding), NOOP, UID SEARCH, FETCH (envelope,
 * bodystructure, body parts via literals, flags), UID STORE, APPEND with
 * literal payloads, EXPUNGE, and a real IDLE push loop (DONE on wake).
 * Command execution is serialized per connection (one tag in flight);
 * untagged responses fold into the pending command or the IDLE listener.
 * Real sockets come from node:net/node:tls (lazily imported); tests inject a
 * scripted double (connectors conventions: I/O only behind ports).
 */
import { connect as netConnect } from 'node:net';
import { connect as tlsConnect, TLSSocket } from 'node:tls';
import { ConnectorAuthFailedError, ConnectorPlatformError, ConnectorStateError } from '../../core/errors/index.js';
import { toBase64 } from '../../../core/utils/index.js';
import {
  ImapStreamParser,
  classifyImapLine,
  foldUntaggedIntoMailboxState,
  parseFetchResponse,
  parseListTokens,
  stripStar,
  utf8Encode,
  type ImapFetchRecord,
  type ImapMailbox,
  type ImapResponse,
  type MailboxState,
  type ImapEnvelope,
} from './imap-parser.js';
import { parseBodyStructure, type BodyStructurePart } from './bodystructure.js';

/* ------------------------------------------------------------------ */
/* Socket port                                                          */
/* ------------------------------------------------------------------ */

/** A raw, ordered, byte-duplex socket (the ONLY I/O surface of this client). */
export interface ImapSocket {
  /** Send bytes (must not throw on normal close races). */
  write(bytes: Uint8Array): void;
  /** Register the data handler (single consumer; replaced on TLS upgrade). */
  onData(handler: (chunk: Uint8Array) => void): void;
  /** Close both directions. */
  close(): void;
  /** Whether the socket is closed. */
  readonly closed: boolean;
  /** STARTTLS upgrade (returns the TLS socket view; absent = unsupported). */
  upgradeTls?(): ImapSocket;
}

/** Dial options for a socket. */
export interface ImapDialOptions {
  host: string;
  port: number;
  /** Connect with TLS from the first byte (IMAPS, port 993). */
  tls: boolean;
  /** Server name for TLS verification. */
  servername?: string;
  signal?: AbortSignal;
}

/** Socket factory (tests inject scripted doubles). */
export type ImapSocketDialer = (opts: ImapDialOptions) => Promise<ImapSocket>;

/** Real-world dialer: node:net (cleartext, for STARTTLS later) or node:tls. */
export const nodeImapDialer: ImapSocketDialer = async (opts): Promise<ImapSocket> => {
  const socket = opts.tls
    ? await new Promise<import('node:tls').TLSSocket>((resolve, reject) => {
        const s = tlsConnect({ host: opts.host, port: opts.port, servername: opts.servername ?? opts.host }, () => resolve(s));
        s.once('error', reject);
        abortOn(opts.signal, () => s.destroy());
      })
    : await new Promise<import('node:net').Socket>((resolve, reject) => {
        const s = netConnect({ host: opts.host, port: opts.port }, () => resolve(s));
        s.once('error', reject);
        abortOn(opts.signal, () => s.destroy());
      });
  return {
    write: (bytes) => {
      if (!socket.destroyed) socket.write(bytes);
    },
    onData: (handler) => {
      socket.on('data', (chunk: Buffer) => handler(new Uint8Array(chunk)));
    },
    close: () => socket.destroy(),
    get closed() {
      return socket.destroyed;
    },
    upgradeTls() {
      // node:tls upgrades the EXISTING socket in place (RFC 3501 STARTTLS):
      // the raw socket's data listeners move to the TLS layer.
      socket.removeAllListeners('data');
      const tls = new TLSSocket(socket, { isServer: false });
      return {
        write: (bytes) => {
          if (!tls.destroyed) tls.write(bytes);
        },
        onData: (handler) => {
          tls.on('data', (chunk: Buffer) => handler(new Uint8Array(chunk)));
        },
        close: () => tls.destroy(),
        get closed() {
          return tls.destroyed;
        },
      };
    },
  };
};

/** Destroy a socket when the signal fires while connecting. */
function abortOn(signal: AbortSignal | undefined, destroy: () => void): void {
  signal?.addEventListener('abort', destroy, { once: true });
}

/* ------------------------------------------------------------------ */
/* Client                                                              */
/* ------------------------------------------------------------------ */

/** One executed command's outcome. */
export interface ImapCommandResult {
  status: 'OK' | 'NO' | 'BAD';
  text: string;
  /** Untagged responses received while the command was in flight. */
  untagged: ImapResponse[];
}

/** A fetched message summary (metadata + structure; bodies fetched lazily). */
export interface ImapMessageSummary {
  uid: number;
  sequenceNumber: number;
  flags: string[];
  internalDate: string | null;
  sizeBytes: number | null;
  envelope: ImapEnvelope | null;
  bodyStructure: BodyStructurePart | null;
  /** Body literals keyed by their specifier ("BODY[1]", "BODY[HEADER]"). */
  bodyLiterals: Map<string, Uint8Array>;
}

/** IDLE push events surfaced to callers. */
export type ImapIdleEvent =
  | { kind: 'exists'; count: number }
  | { kind: 'expunge'; sequenceNumber: number }
  | { kind: 'recent'; count: number }
  | { kind: 'fetch'; sequenceNumber: number; flags: string[] };

/** Client construction options. */
export interface ImapClientOptions {
  host: string;
  port: number;
  /** Implicit TLS (993). When false the socket is cleartext unless startTls upgrades it. */
  tls?: boolean;
  /** Issue STARTTLS before LOGIN when the server advertises it (cleartext sockets only). */
  startTls?: boolean;
  user: string;
  /** Password for LOGIN, or the OAuth2 access token for XOAUTH2. */
  password: string;
  /** Auth mechanism: classic LOGIN (default) or XOAUTH2 (token in `password`). */
  authMechanism?: 'login' | 'xoauth2';
  dialer?: ImapSocketDialer;
  now?: () => number;
  /** Greeting timeout (ms, default 5000). */
  greetingTimeoutMs?: number;
}

/**
 * ImapClient — one connection, serialized commands. Everything above the
 * socket is pure protocol logic; the socket port keeps it offline-testable.
 */
export class ImapClient {
  private readonly opts: ImapClientOptions;
  private readonly dialer: ImapSocketDialer;
  private socket: ImapSocket | null = null;
  private readonly parser = new ImapStreamParser();
  /** Serialized command queue tail (IMAP: one command in flight per connection). */
  private queueTail: Promise<unknown> = Promise.resolve();
  private pendingTag: string | null = null;
  private pendingUntagged: ImapResponse[] = [];
  private pendingResolve: ((result: ImapCommandResult) => void) | null = null;
  private pendingReject: ((error: Error) => void) | null = null;
  private continuationSend: (() => void) | null = null;
  /** Waiter for the next untagged line when no command is pending (greeting). */
  private lineWaiter: ((response: ImapResponse) => void) | null = null;
  private tagSeq = 0;
  private mailboxState: MailboxState | null = null;
  private selectedMailbox: string | null = null;
  private idleListener: ((event: ImapIdleEvent) => void) | null = null;
  private idleTag: string | null = null;
  /** Resolved when the IDLE session's tagged completion reply lands. */
  private idleDone: (() => void) | null = null;
  private closeHandler: (() => void) | null = null;
  private capabilitiesCache: string[] | null = null;
  /** Untagged lines that arrived before any consumer armed (server greeting). */
  private earlyResponses: ImapResponse[] = [];

  constructor(opts: ImapClientOptions) {
    this.opts = opts;
    this.dialer = opts.dialer ?? nodeImapDialer;
  }

  /** Currently selected mailbox name (null when none). */
  get currentMailbox(): string | null {
    return this.selectedMailbox;
  }

  /** Latest folded mailbox state of the selected mailbox. */
  get mailbox(): MailboxState | null {
    return this.mailboxState;
  }

  /** Whether the socket is live. */
  get connected(): boolean {
    return this.socket !== null && !this.socket.closed;
  }

  /** Register a one-shot socket-close observer. */
  onClosed(handler: () => void): void {
    this.closeHandler = handler;
  }

  /* ---------------- connection lifecycle ---------------- */

  /** Connect, read the greeting, authenticate (optionally STARTTLS first). */
  async connect(signal?: AbortSignal): Promise<void> {
    if (this.connected) return;
    const socket = await this.dialer({ host: this.opts.host, port: this.opts.port, tls: this.opts.tls ?? false, servername: this.opts.host, signal });
    this.socket = socket;
    socket.onData((chunk) => this.receive(chunk));
    // greeting: `* OK ...` (or `* PREAUTH ...`)
    const greeting = await this.waitGreeting(this.opts.greetingTimeoutMs ?? 5000);
    const tokens = stripStar(greeting.tokens);
    if (tokens[0] === 'PREAUTH') {
      return; // pre-authenticated connection
    }
    if (tokens[0] !== 'OK') {
      throw new ConnectorAuthFailedError('imap server refused the connection (no OK greeting)', 'email-imap', 'greeting');
    }
    if (this.opts.startTls === true && this.opts.tls !== true) {
      await this.startTls();
    }
    await this.authenticate();
  }

  /** TLS-upgrade a cleartext connection via STARTTLS (RFC 3501 §6.2.1). */
  private async startTls(): Promise<void> {
    const caps = await this.capabilities();
    if (!caps.includes('STARTTLS')) return;
    const res = await this.exec('STARTTLS');
    if (res.status !== 'OK') {
      throw new ConnectorPlatformError(`imap STARTTLS refused: ${res.text}`, 'email-imap', { retryable: false });
    }
    const socket = this.socket;
    if (socket === null) throw new ConnectorStateError('imap socket vanished during STARTTLS', 'email-imap', 'connected', 'connected');
    // node:tls upgrades the SAME socket in place; the scripted doubles simply
    // return themselves from the optional hook.
    const upgraded = socket.upgradeTls?.();
    if (upgraded !== undefined) this.adoptSocket(upgraded);
    this.capabilitiesCache = null; // capabilities reset after TLS negotiation
  }

  /** Adopt a (new/upgraded) socket onto this client. */
  private adoptSocket(socket: ImapSocket): void {
    this.socket = socket;
    socket.onData((chunk) => this.receive(chunk));
  }

  /** Authenticate via LOGIN or AUTHENTICATE XOAUTH2 (SASL). */
  private async authenticate(): Promise<void> {
    if (this.opts.authMechanism === 'xoauth2') {
      // SASL XOAUTH2: base64("user=<u>\x01auth=Bearer <t>\x01\x01")
      const sasl = toBase64(new TextEncoder().encode(`user=${this.opts.user}\x01auth=Bearer ${this.opts.password}\x01\x01`));
      const res = await this.execWithContinuation('AUTHENTICATE XOAUTH2', sasl);
      if (res.status !== 'OK') {
        throw new ConnectorAuthFailedError(`imap XOAUTH2 failed: ${res.text}`, 'email-imap', 'auth_failed');
      }
      return;
    }
    const res = await this.exec(`LOGIN ${quoteAtom(this.opts.user)} ${quoteAtom(this.opts.password)}`);
    if (res.status !== 'OK') {
      throw new ConnectorAuthFailedError(`imap LOGIN failed: ${res.text}`, 'email-imap', 'auth_failed');
    }
  }

  /** Wait for the untagged greeting line (early arrivals are buffered). */
  private waitGreeting(timeoutMs: number): Promise<ImapResponse & { kind: 'untagged' }> {
    const early = this.earlyResponses.shift();
    if (early !== undefined && early.kind === 'untagged') {
      return Promise.resolve(early);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.lineWaiter = null;
        reject(new ConnectorPlatformError('imap greeting timeout', 'email-imap', { retryable: true }));
      }, timeoutMs);
      this.lineWaiter = (response) => {
        clearTimeout(timer);
        this.lineWaiter = null;
        resolve(response as ImapResponse & { kind: 'untagged' });
      };
    });
  }

  /* ---------------- core command engine ---------------- */

  /** Server capabilities (CAPABILITY response, cached per connection phase). */
  async capabilities(): Promise<string[]> {
    if (this.capabilitiesCache !== null) return this.capabilitiesCache;
    const res = await this.exec('CAPABILITY');
    if (res.status !== 'OK') return [];
    for (const response of res.untagged) {
      if (response.kind !== 'untagged') continue;
      const tokens = stripStar(response.tokens);
      if (tokens[0] === 'CAPABILITY') {
        this.capabilitiesCache = tokens.slice(1).map((t) => String(t).toUpperCase());
        return this.capabilitiesCache;
      }
    }
    return [];
  }

  /**
   * Execute one command; untagged responses collect until the tagged reply.
   * Commands serialize on the connection (IMAP allows one in flight).
   */
  exec(command: string, signal?: AbortSignal): Promise<ImapCommandResult> {
    const run = this.queueTail.then(() => this.dispatch(command, undefined, signal));
    this.queueTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** Execute a command whose first server reply is a continuation (SASL). */
  private execWithContinuation(command: string, continuationLine: string, signal?: AbortSignal): Promise<ImapCommandResult> {
    const run = this.queueTail.then(() => this.dispatch(command, { continuationLine }, signal));
    this.queueTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** APPEND: literal payload announced with {N}, sent after `+`. */
  private execAppend(mailbox: string, raw: Uint8Array, flags: readonly string[], signal?: AbortSignal): Promise<ImapCommandResult> {
    const run = this.queueTail.then(() => {
      const flagPart = flags.length > 0 ? ` (${flags.join(' ')})` : '';
      return this.dispatch(`APPEND ${quoteAtom(mailbox)}${flagPart} {${raw.length}}`, { literalBytes: raw }, signal);
    });
    this.queueTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** The serialized dispatcher: writes the tagged command and awaits its reply. */
  private dispatch(
    command: string,
    continuation: { continuationLine: string } | { literalBytes: Uint8Array } | undefined,
    signal?: AbortSignal,
  ): Promise<ImapCommandResult> {
    return new Promise<ImapCommandResult>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new ConnectorStateError('imap command aborted before send', 'email-imap', 'disconnected', 'connected'));
        return;
      }
      if (this.socket === null || this.socket.closed) {
        reject(new ConnectorStateError('imap socket is not connected', 'email-imap', 'disconnected', 'connected'));
        return;
      }
      const tag = `A${String(++this.tagSeq).padStart(3, '0')}`;
      this.pendingTag = tag;
      this.pendingUntagged = [];
      this.pendingResolve = resolve;
      this.pendingReject = reject;
      if (continuation !== undefined) {
        this.continuationSend = () => {
          if ('literalBytes' in continuation) {
            // APPEND literals: after the `+` only the exact byte count + CRLF
            this.socket?.write(continuation.literalBytes);
            this.socket?.write(utf8Encode('\r\n'));
          } else if ('continuationLine' in continuation) {
            this.sendLine(continuation.continuationLine);
          }
          this.continuationSend = null;
        };
      }
      this.sendLine(`${tag} ${command}`);
    });
  }

  /** Send a line (CRLF-terminated). */
  private sendLine(line: string): void {
    this.socket?.write(utf8Encode(`${line}\r\n`));
  }

  /** Route one incoming logical line. */
  private receive(chunk: Uint8Array): void {
    let lines;
    try {
      lines = this.parser.feed(chunk);
    } catch (e) {
      this.failPending(e);
      return;
    }
    for (const line of lines) {
      const response = classifyImapLine(line);
      if (response === null) continue;
      if (response.kind === 'continuation') {
        if (this.continuationSend !== null) {
          this.continuationSend();
        }
        continue;
      }
      if (response.kind === 'untagged') {
        if (this.pendingResolve === null && this.lineWaiter !== null) {
          this.lineWaiter(response);
          continue;
        }
        if (this.pendingResolve === null && this.lineWaiter === null) {
          // no consumer armed yet (server greeting racing the connect path):
          // buffer it for the next lineWaiter while folding state/IDLE
          this.earlyResponses.push(response);
        }
        this.handleUntagged(response);
        continue;
      }
      // tagged reply: resolve the pending command (or terminate IDLE)
      if (this.pendingResolve !== null && this.pendingTag === response.tag) {
        const resolve = this.pendingResolve;
        const untagged = this.pendingUntagged;
        this.pendingTag = null;
        this.pendingResolve = null;
        this.pendingReject = null;
        this.continuationSend = null;
        resolve({ status: response.status, text: response.text, untagged });
        continue;
      }
      if (this.pendingResolve === null && this.idleTag !== null && response.tag === this.idleTag) {
        // DONE completion for an IDLE session
        const done = this.idleDone;
        this.idleTag = null;
        this.idleDone = null;
        done?.();
      }
    }
  }

  /** Fold an untagged response into pending command + mailbox/IDLE state. */
  private handleUntagged(response: ImapResponse): void {
    if (response.kind !== 'untagged') return;
    // mailbox-state folding (EXISTS/RECENT/UIDVALIDITY/UIDNEXT/...)
    if (this.mailboxState !== null) {
      this.mailboxState = foldUntaggedIntoMailboxState(this.mailboxState, response);
    }
    if (this.idleListener !== null) {
      const event = idleEventOf(response);
      if (event !== null) this.idleListener(event);
    }
    if (this.pendingResolve !== null) {
      this.pendingUntagged.push(response);
    }
  }

  /** Fail the pending command with an error (socket/parser failures). */
  private failPending(e: unknown): void {
    const reject = this.pendingReject;
    this.pendingTag = null;
    this.pendingResolve = null;
    this.pendingReject = null;
    this.continuationSend = null;
    reject?.(e instanceof Error ? e : new Error(String(e)));
  }

  /* ---------------- IMAP surface ---------------- */

  /** LIST mailboxes (reference "" pattern "*"). */
  async listMailboxes(pattern = '*', signal?: AbortSignal): Promise<ImapMailbox[]> {
    const res = await this.exec(`LIST "" ${quoteAtom(pattern)}`, signal);
    if (res.status !== 'OK') {
      throw new ConnectorPlatformError(`imap LIST failed: ${res.text}`, 'email-imap', { retryable: false });
    }
    const out: ImapMailbox[] = [];
    for (const response of res.untagged) {
      if (response.kind !== 'untagged') continue;
      const mailbox = parseListTokens(response.tokens);
      if (mailbox !== null) out.push(mailbox);
    }
    return out;
  }

  /** SELECT a mailbox (read-write) and fold its state. */
  async select(mailbox: string, signal?: AbortSignal): Promise<MailboxState> {
    const res = await this.exec(`SELECT ${quoteAtom(mailbox)}`, signal);
    if (res.status !== 'OK') {
      throw new ConnectorPlatformError(`imap SELECT '${mailbox}' failed: ${res.text}`, 'email-imap', { retryable: false });
    }
    this.selectedMailbox = mailbox;
    this.mailboxState = foldState(res.untagged);
    return this.mailboxState;
  }

  /** EXAMINE a mailbox read-only (state folding without write access). */
  async examine(mailbox: string, signal?: AbortSignal): Promise<MailboxState> {
    const res = await this.exec(`EXAMINE ${quoteAtom(mailbox)}`, signal);
    if (res.status !== 'OK') {
      throw new ConnectorPlatformError(`imap EXAMINE '${mailbox}' failed: ${res.text}`, 'email-imap', { retryable: false });
    }
    this.selectedMailbox = mailbox;
    this.mailboxState = foldState(res.untagged);
    return this.mailboxState;
  }

  /** NOOP — liveness probe; also collects pending untagged updates. */
  noop(signal?: AbortSignal): Promise<ImapCommandResult> {
    return this.exec('NOOP', signal);
  }

  /** UID SEARCH with raw criteria (e.g. 'ALL', 'UID 100:*', 'SINCE 1-Feb-2026'). */
  async uidSearch(criteria: string, signal?: AbortSignal): Promise<number[]> {
    const res = await this.exec(`UID SEARCH ${criteria}`, signal);
    if (res.status !== 'OK') {
      throw new ConnectorPlatformError(`imap UID SEARCH failed: ${res.text}`, 'email-imap', { retryable: false });
    }
    for (const response of res.untagged) {
      if (response.kind !== 'untagged') continue;
      const tokens = stripStar(response.tokens);
      if (tokens[0] === 'SEARCH') {
        return tokens.slice(1).filter((t): t is number => typeof t === 'number');
      }
    }
    return [];
  }

  /**
   * UID FETCH — items always include UID; envelope/bodystructure/flags/
   * internaldate/rfc822.size are controlled by opts; bodyPeekSections adds
   * BODY.PEEK[...] literal fetches (returned in bodyLiterals).
   */
  async uidFetch(
    uids: readonly number[],
    opts: { envelope?: boolean; bodyStructure?: boolean; flags?: boolean; internalDate?: boolean; size?: boolean; bodyPeekSections?: readonly string[] } = {},
    signal?: AbortSignal,
  ): Promise<ImapMessageSummary[]> {
    if (uids.length === 0) return [];
    const set = uidSet(uids);
    const items: string[] = ['UID'];
    if (opts.flags !== false) items.push('FLAGS');
    if (opts.envelope === true) items.push('ENVELOPE');
    if (opts.bodyStructure === true) items.push('BODYSTRUCTURE');
    if (opts.internalDate === true) items.push('INTERNALDATE');
    if (opts.size === true) items.push('RFC822.SIZE');
    for (const section of opts.bodyPeekSections ?? []) {
      items.push(`BODY.PEEK[${section}]`);
    }
    const res = await this.exec(`UID FETCH ${set} (${items.join(' ')})`, signal);
    if (res.status !== 'OK') {
      throw new ConnectorPlatformError(`imap UID FETCH failed: ${res.text}`, 'email-imap', { retryable: false });
    }
    const out: ImapMessageSummary[] = [];
    for (const untagged of res.untagged) {
      const record = parseFetchResponse(untagged);
      if (record === null) continue;
      out.push(summaryOf(record));
    }
    return out.sort((a, b) => a.uid - b.uid);
  }

  /** Fetch one body section's bytes (BODY.PEEK — never sets \Seen). */
  async fetchBodyPart(uid: number, section: string, signal?: AbortSignal): Promise<Uint8Array | null> {
    const summaries = await this.uidFetch([uid], { flags: false, bodyPeekSections: [section] }, signal);
    const summary = summaries[0];
    if (summary === undefined) return null;
    return summary.bodyLiterals.get(`BODY[${section}]`) ?? null;
  }

  /** UID STORE flags (`+FLAGS.SILENT (\Seen)` style action). */
  async uidStore(uids: readonly number[], action: string, flags: readonly string[], signal?: AbortSignal): Promise<ImapCommandResult> {
    const res = await this.exec(`UID STORE ${uidSet(uids)} ${action} (${flags.join(' ')})`, signal);
    if (res.status !== 'OK') {
      throw new ConnectorPlatformError(`imap UID STORE failed: ${res.text}`, 'email-imap', { retryable: false });
    }
    return res;
  }

  /**
   * APPEND a raw RFC 2822 message to a mailbox (used to file sent mail).
   * Literal payload: announce the size, wait for `+`, send the bytes.
   */
  append(mailbox: string, raw: Uint8Array, flags: readonly string[] = [], signal?: AbortSignal): Promise<ImapCommandResult> {
    return this.execAppend(mailbox, raw, flags, signal);
  }

  /** EXPUNGE the selected mailbox (permanently removes \Deleted messages). */
  expunge(signal?: AbortSignal): Promise<ImapCommandResult> {
    return this.exec('EXPUNGE', signal);
  }

  /* ---------------- IDLE push loop ---------------- */

  /**
   * One IDLE session: enter IDLE, push untagged events to `onEvent` until a
   * wake condition (event where `wakeOn` returns true, or timeoutMs elapses),
   * then send DONE and resolve with the collected events once the tagged
   * completion reply arrives.
   */
  async idle(onEvent: (event: ImapIdleEvent) => void, opts: { timeoutMs?: number; wakeOn?: (event: ImapIdleEvent) => boolean; signal?: AbortSignal } = {}): Promise<ImapIdleEvent[]> {
    const events: ImapIdleEvent[] = [];
    const wakeOn = opts.wakeOn ?? (() => true);
    return new Promise<ImapIdleEvent[]>((resolve, reject) => {
      let settled = false;
      let finished = false;
      const settle = (error?: Error): void => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        if (error !== undefined) reject(error);
        else resolve(events);
      };
      const timer = opts.timeoutMs !== undefined && opts.timeoutMs > 0 ? setTimeout(() => finish(), opts.timeoutMs) : null;
      const finish = (): void => {
        if (finished) return;
        finished = true;
        // leave IDLE: DONE terminates the session; the server replies <tag> OK
        this.idleListener = null;
        this.idleDone = () => settle();
        this.sendLine('DONE');
        // safety deadline: a server that never replies to DONE must not hang
        setTimeout(() => {
          this.idleDone = null;
          settle();
        }, 2000);
      };
      const tag = `A${String(++this.tagSeq).padStart(3, '0')}`;
      this.idleListener = (event) => {
        events.push(event);
        onEvent(event);
        if (wakeOn(event)) finish();
      };
      this.idleTag = tag;
      this.sendLine(`${tag} IDLE`);
      if (opts.signal?.aborted) {
        finish();
        return;
      }
      opts.signal?.addEventListener('abort', () => finish(), { once: true });
    });
  }

  /**
   * IDLE push loop: re-enter IDLE forever, invoking `onWake` with the pushed
   * events after every session. Resolves when `signal` aborts. The connector
   * uses this when useIdle is configured (falls back to polling otherwise).
   */
  async idleLoop(onWake: (events: readonly ImapIdleEvent[]) => Promise<void>, opts: { idleTimeoutMs?: number; signal?: AbortSignal } = {}): Promise<void> {
    const signal = opts.signal;
    while (signal?.aborted !== true) {
      const events = await this.idle(() => undefined, { timeoutMs: opts.idleTimeoutMs, signal });
      if (events.length > 0) {
        await onWake(events);
      }
    }
  }

  /* ---------------- teardown ---------------- */

  /** LOGOUT + close (idempotent). */
  async logout(): Promise<void> {
    if (!this.connected) return;
    try {
      if (this.pendingResolve === null && this.idleTag === null) {
        await this.exec('LOGOUT');
      }
    } catch {
      // best-effort: socket teardown below is authoritative
    }
    this.close();
  }

  /** Hard close. */
  close(): void {
    this.idleDone = null;
    this.idleListener = null;
    this.idleTag = null;
    const socket = this.socket;
    this.socket = null;
    this.selectedMailbox = null;
    this.mailboxState = null;
    this.capabilitiesCache = null;
    if (socket !== null && !socket.closed) socket.close();
    this.closeHandler?.();
  }
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

/** Fold SELECT/EXAMINE untagged responses into a MailboxState. */
function foldState(untagged: readonly ImapResponse[]): MailboxState {
  let state: MailboxState = { exists: 0, recent: 0, unseen: null, uidValidity: null, uidNext: null, highestModSeq: null };
  for (const response of untagged) {
    state = foldUntaggedIntoMailboxState(state, response);
  }
  return state;
}

/** Build an ImapMessageSummary from a parsed FETCH record. */
function summaryOf(record: ImapFetchRecord): ImapMessageSummary {
  let uid = 0;
  let flags: string[] = [];
  let internalDate: string | null = null;
  let sizeBytes: number | null = null;
  let envelope: ImapEnvelope | null = null;
  let bodyStructure: BodyStructurePart | null = null;
  const bodyLiterals = new Map<string, Uint8Array>();
  for (const item of record.items) {
    switch (item.key) {
      case 'UID':
        uid = item.value;
        break;
      case 'FLAGS':
        flags = item.value;
        break;
      case 'INTERNALDATE':
        internalDate = item.value;
        break;
      case 'RFC822.SIZE':
        sizeBytes = item.value;
        break;
      case 'ENVELOPE':
        envelope = item.value;
        break;
      case 'BODYSTRUCTURE':
        bodyStructure = parseBodyStructure(item.value);
        break;
      case 'LITERAL':
        bodyLiterals.set(item.specifier.replace(/^BODY\.PEEK\[/i, 'BODY['), item.bytes);
        break;
    }
  }
  return { uid, sequenceNumber: record.sequenceNumber, flags, internalDate, sizeBytes, envelope, bodyStructure, bodyLiterals };
}

/** Quote an IMAP atom when it contains specials (RFC 3501 quoted form). */
function quoteAtom(value: string): string {
  if (value.length === 0) return '""';
  if (/^[^\s()\[\]{}"*\\]+$/.test(value)) return value;
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** Compact a UID list into a sequence set (ranges: "1:3,5,9"). */
export function uidSet(uids: readonly number[]): string {
  const sorted = [...uids].sort((a, b) => a - b);
  const parts: string[] = [];
  let start = 0;
  for (let i = 1; i <= sorted.length; i++) {
    if (i === sorted.length || sorted[i]! !== sorted[i - 1]! + 1) {
      const from = sorted[start]!;
      const to = sorted[i - 1]!;
      parts.push(from === to ? `${from}` : `${from}:${to}`);
      start = i;
    }
  }
  return parts.length > 0 ? parts.join(',') : '1:*';
}

/** Map an untagged response onto an IDLE push event. */
function idleEventOf(response: ImapResponse): ImapIdleEvent | null {
  if (response.kind !== 'untagged') return null;
  const tokens = stripStar(response.tokens);
  const first = tokens[0];
  const second = tokens[1];
  if (typeof first === 'number' && typeof second === 'string') {
    if (second === 'EXISTS') return { kind: 'exists', count: first };
    if (second === 'RECENT') return { kind: 'recent', count: first };
    if (second === 'EXPUNGE') return { kind: 'expunge', sequenceNumber: first };
    if (second === 'FETCH') {
      const flags = tokens.slice(2).filter((t): t is string => typeof t === 'string');
      return { kind: 'fetch', sequenceNumber: first, flags };
    }
  }
  return null;
}
