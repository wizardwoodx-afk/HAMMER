/**
 * SMTP client (RFC 5321) over a raw byte-socket port: greeting, EHLO with
 * multi-line capability parsing, STARTTLS upgrade (socket-level TLS hook),
 * AUTH PLAIN + AUTH LOGIN (SASL base64 exchange), MAIL FROM / RCPT TO / DATA
 * with proper dot-stuffing and a final ".", QUIT. Messages are built with the
 * suite's shared RFC 2822 builder (UTF-8 bodies + attachments, base64) and
 * sent as UTF-8 bytes. Real sockets come from node:net/node:tls; tests inject
 * a scripted double (I/O only behind the SmtpSocket port).
 */
import { connect as netConnect } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { ConnectorAuthFailedError, ConnectorPlatformError, ConnectorStateError } from '../../core/errors/index.js';
import { toBase64 } from '../../../core/utils/index.js';
import { buildRfc2822, type OutgoingAttachment } from '../gmail/rfc2822.js';

/** A raw, ordered, byte-duplex socket (the ONLY I/O surface of this client). */
export interface SmtpSocket {
  write(bytes: Uint8Array): void;
  onData(handler: (chunk: Uint8Array) => void): void;
  close(): void;
  readonly closed: boolean;
  /** STARTTLS upgrade hook (returns the TLS view; absent = unsupported). */
  upgradeTls?(): SmtpSocket;
}

/** Dial options. */
export interface SmtpDialOptions {
  host: string;
  port: number;
  /** Implicit TLS (smtps, port 465). */
  tls: boolean;
  servername?: string;
  signal?: AbortSignal;
}

/** Socket factory (tests inject scripted doubles). */
export type SmtpSocketDialer = (opts: SmtpDialOptions) => Promise<SmtpSocket>;

/** Real-world dialer: node:net (cleartext, for STARTTLS) or node:tls. */
export const nodeSmtpDialer: SmtpSocketDialer = async (opts): Promise<SmtpSocket> => {
  const socket = opts.tls
    ? await new Promise<import('node:tls').TLSSocket>((resolve, reject) => {
        const s = tlsConnect({ host: opts.host, port: opts.port, servername: opts.servername ?? opts.host }, () => resolve(s));
        s.once('error', reject);
        opts.signal?.addEventListener('abort', () => s.destroy(), { once: true });
      })
    : await new Promise<import('node:net').Socket>((resolve, reject) => {
        const s = netConnect({ host: opts.host, port: opts.port }, () => resolve(s));
        s.once('error', reject);
        opts.signal?.addEventListener('abort', () => s.destroy(), { once: true });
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
  };
};

/** One parsed SMTP reply (multi-line replies folded into one record). */
export interface SmtpReply {
  code: number;
  /** Final line's text (enhanced status code when the server sends one). */
  text: string;
  /** All text lines (capability lines included). */
  lines: string[];
}

/** An outbound email (UTF-8 text + optional HTML + attachments). */
export interface SmtpSendOptions {
  from: string;
  to: readonly string[];
  cc?: readonly string[];
  subject: string;
  text: string;
  html?: string;
  attachments?: readonly OutgoingAttachment[];
  /** Threading headers for replies. */
  inReplyTo?: string | null;
  messageId?: string;
  at?: number;
}

/** Client construction options. */
export interface SmtpClientOptions {
  host: string;
  port: number;
  /** Implicit TLS (465). Default false (STARTTLS-capable cleartext, 587). */
  tls?: boolean;
  /** Issue STARTTLS when the server advertises it (default true on cleartext). */
  startTls?: boolean;
  user?: string;
  password?: string;
  /** Auth method preference (default 'plain', falls back per EHLO capabilities). */
  authMethod?: 'plain' | 'login';
  /** EHLO greeting domain (default 'rsirals.local'). */
  heloDomain?: string;
  dialer?: SmtpSocketDialer;
  /** Per-reply read timeout (ms, default 5000). */
  timeoutMs?: number;
}

/**
 * SmtpClient — one connection, sequential dialogue commands. The full mail
 * submission path (EHLO → [STARTTLS → EHLO] → AUTH → MAIL → RCPT → DATA →
 * dot-stuffed payload → QUIT) is real protocol state, not stubs.
 */
export class SmtpClient {
  private readonly opts: SmtpClientOptions;
  private readonly dialer: SmtpSocketDialer;
  private socket: SmtpSocket | null = null;
  private buffer = '';
  private waiter: ((reply: SmtpReply) => void) | null = null;
  private capabilities = new Set<string>();

  constructor(opts: SmtpClientOptions) {
    this.opts = opts;
    this.dialer = opts.dialer ?? nodeSmtpDialer;
  }

  /** Whether the socket is live. */
  get connected(): boolean {
    return this.socket !== null && !this.socket.closed;
  }

  /** Capabilities advertised by the last EHLO (tests + STARTTLS decisions). */
  get serverCapabilities(): string[] {
    return [...this.capabilities];
  }

  /* ---------------- lifecycle ---------------- */

  /** Connect, read the greeting, EHLO (+ STARTTLS when available). */
  async connect(signal?: AbortSignal): Promise<void> {
    if (this.connected) return;
    const socket = await this.dialer({ host: this.opts.host, port: this.opts.port, tls: this.opts.tls ?? false, servername: this.opts.host });
    this.socket = socket;
    socket.onData((chunk) => this.receive(chunk));
    const greeting = await this.readReply();
    if (greeting.code !== 220) {
      throw new ConnectorPlatformError(`smtp greeting refused: ${greeting.code} ${greeting.text}`, 'email-imap', { retryable: greeting.code >= 500 ? false : true });
    }
    await this.ehlo();
    if (this.opts.tls !== true && (this.opts.startTls ?? true) && this.capabilities.has('STARTTLS')) {
      await this.startTls();
    }
    if (this.opts.user !== undefined && this.opts.password !== undefined) {
      await this.authenticate();
    }
  }

  /** EHLO (with multi-line capability collection). */
  async ehlo(): Promise<SmtpReply> {
    const reply = await this.command(`EHLO ${this.opts.heloDomain ?? 'rsirals.local'}`);
    if (reply.code !== 250) {
      // strict servers: retry with HELO (RFC 5321 §4.1.1.1 fallback)
      const helo = await this.command('HELO rsirals.local');
      if (helo.code !== 250) {
        throw new ConnectorPlatformError(`smtp EHLO/HELO rejected: ${reply.code} ${reply.text}`, 'email-imap', { retryable: false });
      }
      return helo;
    }
    this.capabilities = new Set(reply.lines.map((l) => l.toUpperCase().split(/\s+/)[0]!).filter(Boolean));
    return reply;
  }

  /** STARTTLS: 220 → socket-level TLS upgrade → re-EHLO (new capabilities). */
  private async startTls(): Promise<void> {
    const reply = await this.command('STARTTLS');
    if (reply.code !== 220) {
      throw new ConnectorPlatformError(`smtp STARTTLS refused: ${reply.code} ${reply.text}`, 'email-imap', { retryable: false });
    }
    const socket = this.socket;
    if (socket === null) throw new ConnectorStateError('smtp socket vanished during STARTTLS', 'email-imap', 'connected', 'connected');
    const upgraded = socket.upgradeTls?.();
    if (upgraded !== undefined) {
      this.socket = upgraded;
      this.socket.onData((chunk) => this.receive(chunk));
    }
    this.buffer = '';
    this.capabilities.clear();
    await this.ehlo();
  }

  /** Authenticate via AUTH PLAIN or AUTH LOGIN (per config + capabilities). */
  private async authenticate(): Promise<void> {
    const mechs = this.authMechanisms;
    const prefer = this.opts.authMethod ?? 'plain';
    const tryPlain = prefer === 'plain' && (mechs.length === 0 || mechs.includes('PLAIN'));
    if (tryPlain) {
      // AUTH PLAIN: base64("\0user\0password") — RFC 4616
      const sasl = toBase64(new TextEncoder().encode(`\0${this.opts.user}\0${this.opts.password}`));
      const reply = await this.command(`AUTH PLAIN ${sasl}`);
      if (reply.code === 235) return;
      if (reply.code !== 502 && reply.code !== 504) {
        throw new ConnectorAuthFailedError(`smtp AUTH PLAIN failed: ${reply.code} ${reply.text}`, 'email-imap', 'auth_failed');
      }
      // server dislikes inline PLAIN — fall through to LOGIN
    }
    if (mechs.length === 0 || mechs.includes('LOGIN') || tryPlain) {
      await this.authLogin();
      return;
    }
    throw new ConnectorAuthFailedError('smtp server advertises no supported AUTH mechanism', 'email-imap', 'auth_unsupported');
  }

  /** AUTH LOGIN: 334 → base64(user) → 334 → base64(password) → 235. */
  private async authLogin(): Promise<void> {
    const start = await this.command('AUTH LOGIN');
    if (start.code !== 334) {
      throw new ConnectorAuthFailedError(`smtp AUTH LOGIN refused: ${start.code} ${start.text}`, 'email-imap', 'auth_failed');
    }
    const userReply = await this.command(toBase64(new TextEncoder().encode(this.opts.user ?? '')));
    if (userReply.code !== 334) {
      throw new ConnectorAuthFailedError(`smtp AUTH LOGIN user rejected: ${userReply.code}`, 'email-imap', 'auth_failed');
    }
    const passReply = await this.command(toBase64(new TextEncoder().encode(this.opts.password ?? '')));
    if (passReply.code !== 235) {
      throw new ConnectorAuthFailedError(`smtp AUTH LOGIN failed: ${passReply.code} ${passReply.text}`, 'email-imap', 'auth_failed');
    }
  }

  /* ---------------- dialogue ---------------- */

  /** Send one command line and await its (folded) reply. */
  private async command(line: string): Promise<SmtpReply> {
    if (this.socket === null || this.socket.closed) {
      throw new ConnectorStateError('smtp socket is not connected', 'email-imap', 'disconnected', 'connected');
    }
    this.socket.write(encode(`${line}\r\n`));
    return this.readReply();
  }

  /** Read one complete (possibly multi-line) reply. */
  private async readReply(): Promise<SmtpReply> {
    const timeoutMs = this.opts.timeoutMs ?? 5000;
    return new Promise<SmtpReply>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiter = null;
        reject(new ConnectorPlatformError('smtp reply timeout', 'email-imap', { retryable: true }));
      }, timeoutMs);
      this.waiter = (reply) => {
        clearTimeout(timer);
        this.waiter = null;
        resolve(reply);
      };
      // a reply may already be buffered (scripted doubles push fast)
      this.tryResolveWaiter();
    });
  }

  /** Feed socket bytes into the line assembler. */
  private receive(chunk: Uint8Array): void {
    this.buffer += decode(chunk);
    this.tryResolveWaiter();
  }

  /** Resolve the pending reply waiter when the buffer holds a complete reply. */
  private tryResolveWaiter(): void {
    for (;;) {
      const crlf = this.buffer.indexOf('\r\n');
      if (crlf === -1) return;
      const line = this.buffer.slice(0, crlf);
      this.buffer = this.buffer.slice(crlf + 2);
      // multi-line reply: "250-PIPELINING" continues; "250 OK" terminates
      const codeMatch = /^(\d{3})([ -])?(.*)$/.exec(line);
      if (codeMatch === null) continue; // junk line
      const code = Number(codeMatch[1]);
      const separator = codeMatch[2] ?? ' ';
      const text = codeMatch[3] ?? '';
      if (separator === '-') {
        this.pendingReplyLines.push(text);
        if (text.toUpperCase().startsWith('AUTH')) this.authMechanisms = text.toUpperCase();
        continue;
      }
      const lines = [...this.pendingReplyLines, text];
      if (text.toUpperCase().startsWith('AUTH')) this.authMechanisms = text.toUpperCase();
      this.pendingReplyLines = [];
      this.waiter?.({ code, text, lines });
      if (this.waiter === null) return;
    }
  }

  private pendingReplyLines: string[] = [];

  /** AUTH mechanisms advertised by the last EHLO (upper-cased verbs). */
  private authMechanisms = '';

  /* ---------------- mail submission ---------------- */

  /**
   * Submit one mail: MAIL FROM → RCPT TO (each recipient) → DATA →
   * dot-stuffed UTF-8 payload → ".". The message itself is built by the
   * shared RFC 2822 builder (base64 bodies, multipart attachments).
   */
  async sendMail(opts: SmtpSendOptions): Promise<{ messageId: string; recipients: string[] }> {
    if (!this.connected) {
      throw new ConnectorStateError('smtp client is not connected', 'email-imap', 'disconnected', 'connected');
    }
    const recipients = [...opts.to, ...(opts.cc ?? [])];
    if (recipients.length === 0) {
      throw new ConnectorPlatformError('smtp send requires at least one recipient', 'email-imap', { retryable: false });
    }
    const mail = await this.command(`MAIL FROM:<${opts.from}>`);
    if (mail.code !== 250) {
      throw new ConnectorPlatformError(`smtp MAIL FROM rejected: ${mail.code} ${mail.text}`, 'email-imap', { retryable: false });
    }
    for (const rcpt of recipients) {
      const reply = await this.command(`RCPT TO:<${rcpt}>`);
      if (reply.code !== 250 && reply.code !== 251) {
        throw new ConnectorPlatformError(`smtp RCPT TO <${rcpt}> rejected: ${reply.code} ${reply.text}`, 'email-imap', { retryable: false });
      }
    }
    const data = await this.command('DATA');
    if (data.code !== 354) {
      throw new ConnectorPlatformError(`smtp DATA refused: ${data.code} ${data.text}`, 'email-imap', { retryable: false });
    }
    const built = buildRfc2822({
      from: opts.from,
      to: [...opts.to],
      cc: opts.cc,
      subject: opts.subject,
      text: opts.text,
      html: opts.html,
      attachments: opts.attachments,
      inReplyTo: opts.inReplyTo ?? null,
      messageId: opts.messageId,
      at: opts.at,
    });
    // dot-stuff: any line starting with '.' gets another '.' (RFC 5321 §4.5.2)
    const stuffed = built.raw
      .split('\r\n')
      .map((l) => (l.startsWith('.') ? `.${l}` : l))
      .join('\r\n');
    this.socket?.write(encode(`${stuffed}\r\n.\r\n`));
    const done = await this.readReply();
    if (done.code !== 250) {
      throw new ConnectorPlatformError(`smtp message rejected after DATA: ${done.code} ${done.text}`, 'email-imap', { retryable: true });
    }
    return { messageId: built.messageId, recipients };
  }

  /** RSET the current transaction (aborts a partial MAIL/RCPT sequence). */
  async rset(): Promise<SmtpReply> {
    return this.command('RSET');
  }

  /** NOOP — liveness probe. */
  async noop(): Promise<SmtpReply> {
    return this.command('NOOP');
  }

  /** QUIT + close (idempotent). */
  async quit(): Promise<void> {
    if (!this.connected) return;
    try {
      await this.command('QUIT');
    } catch {
      // best-effort: teardown below is authoritative
    }
    this.close();
  }

  /** Hard close. */
  close(): void {
    const socket = this.socket;
    this.socket = null;
    this.capabilities.clear();
    if (socket !== null && !socket.closed) socket.close();
  }
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

/** UTF-8 encode. */
function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/** UTF-8 decode. */
function decode(bytes: Uint8Array): string {
  return new TextDecoder('utf-8').decode(bytes);
}
