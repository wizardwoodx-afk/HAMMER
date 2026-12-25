/**
 * Real IMAP4rev1 (RFC 3501) response engine, part 1 — the stream parser:
 * feeds raw socket bytes into a line assembler that understands literals
 * (`{N}\r\n` followed by exactly N raw bytes inside the same logical
 * response), a tokenizer producing IMAP s-expression atoms (numbers, quoted
 * strings with escapes, parenthesized lists, NIL, literal byte buffers), and
 * response classification (untagged `*`, tagged `A001 OK/NO/BAD`, continuation
 * `+`). Everything downstream (client, BODYSTRUCTURE, FETCH, LIST) builds on
 * this file.
 */

/** A literal section carried inside a response (raw bytes, e.g. body parts). */
export interface ImapLiteralToken {
  kind: 'literal';
  bytes: Uint8Array;
}

/** One parsed atom of an IMAP s-expression. */
export type ImapAtom = number | string | null | ImapLiteralToken | ImapAtom[];

/** One assembled logical line: text segments interleaved with literal bytes. */
export interface ImapRawLine {
  /** Segments in wire order; strings are CRLF-stripped text pieces. */
  segments: Array<string | Uint8Array>;
  /** Raw byte length (for limits). */
  bytes: number;
}

/** Classified response kinds. */
export type ImapResponse =
  | { kind: 'untagged'; tokens: ImapAtom[]; line: ImapRawLine }
  | { kind: 'tagged'; tag: string; status: 'OK' | 'NO' | 'BAD'; text: string; tokens: ImapAtom[]; line: ImapRawLine }
  | { kind: 'continuation'; data: string; line: ImapRawLine };

/** Literal announcement at a logical boundary: `...{123}` */
const LITERAL_ANNOUNCE = /\{(\d+)\}$/;

/**
 * ImapStreamParser — the stateful byte-stream → logical-line assembler.
 * Feed() buffers incoming chunks and emits complete logical lines: a CRLF
 * terminates a line UNLESS the text so far ends with `{N}` — then the parser
 * consumes the CRLF plus the next N bytes as one literal segment and keeps
 * assembling the same logical line (RFC 3501 §4.3 literals).
 */
export class ImapStreamParser {
  private buffer = new Uint8Array(0);
  private pending: Array<string | Uint8Array> = [];
  /** Hard cap to keep a hostile server from OOMing the process. */
  constructor(private readonly maxLineBytes = 64 * 1024 * 1024) {}

  /** Feed raw bytes; returns the completed logical lines (possibly empty). */
  feed(chunk: Uint8Array): ImapRawLine[] {
    const merged = new Uint8Array(this.buffer.length + chunk.length);
    merged.set(this.buffer, 0);
    merged.set(chunk, this.buffer.length);
    this.buffer = merged;
    const lines: ImapRawLine[] = [];
    for (;;) {
      const attempt = this.tryTakeLine();
      if (attempt === null) break;
      lines.push(attempt);
    }
    return lines;
  }

  /** Bytes buffered but not yet forming a complete line. */
  get pendingBytes(): number {
    return this.buffer.length;
  }

  /** Try to extract one complete logical line (null = need more bytes). */
  private tryTakeLine(): ImapRawLine | null {
    for (;;) {
      const crlf = indexOfCrLf(this.buffer, 0);
      if (crlf === -1) return null;
      const textPart = utf8Decode(this.buffer.subarray(0, crlf));
      const announce = LITERAL_ANNOUNCE.exec(textPart);
      if (announce === null) {
        // plain complete line
        const line: ImapRawLine = {
          segments: [...this.pending, textPart],
          bytes: [...this.pending, textPart].reduce((n, s) => n + (typeof s === 'string' ? utf8Encode(s).length : s.length), 0),
        };
        this.buffer = this.buffer.subarray(crlf + 2);
        this.pending = [];
        return line;
      }
      // literal requested: need CRLF + N bytes in the buffer
      const literalLen = Number(announce[1]!);
      const afterCrLf = crlf + 2;
      const totalNeeded = afterCrLf + literalLen;
      if (literalLen > this.maxLineBytes) {
        throw new Error(`IMAP literal too large (${literalLen} bytes > ${this.maxLineBytes})`);
      }
      if (this.buffer.length < totalNeeded) {
        return null; // wait for the literal bytes
      }
      // strip the `{N}` announcement from the text, append the literal
      const textBefore = textPart.slice(0, textPart.length - announce[0].length);
      const literal = this.buffer.subarray(afterCrLf, totalNeeded);
      this.pending = [...this.pending, textBefore, literal];
      this.buffer = this.buffer.subarray(totalNeeded);
      // the logical line continues after the literal: loop to find its end
    }
  }
}

/** UTF-8 decode (fatal: replacement chars for garbage). */
export function utf8Decode(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

/** UTF-8 encode. */
export function utf8Encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/** Index of the next CRLF in the buffer (-1 when absent). */
export function indexOfCrLf(buf: Uint8Array, from: number): number {
  for (let i = from; i < buf.length - 1; i++) {
    if (buf[i] === 0x0d && buf[i + 1] === 0x0a) return i;
  }
  return -1;
}

/* ------------------------------------------------------------------ */
/* S-expression tokenizer                                              */
/* ------------------------------------------------------------------ */

/**
 * Tokenize one logical line into IMAP atoms. Handles:
 * - atoms (bare words, e.g. FLAGS, EXISTS, OK)
 * - quoted strings with `\"` and `\\` escapes
 * - parenthesized lists (nested) — parentheses may close in a LATER text
 *   segment after a literal (`FETCH (BODY[] {12}` + <bytes> + `)`)
 * - response codes in square brackets (`[UIDVALIDITY 3857529045]`) → lists
 * - NIL → null, numbers → number
 * - literal segments: a `{N}` announcement at the end of a text segment
 *   binds the NEXT segment's bytes as the value at that position
 */
export function tokenizeImapLine(line: ImapRawLine): ImapAtom[] {
  // Phase 1: flat stream of structural + value tokens across ALL segments.
  const flat: Array<'(' | ')' | '[' | ']' | ImapAtom> = [];
  const segments = line.segments;
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i]!;
    if (typeof segment !== 'string') {
      // a literal not announced by `{N}` text (line began with it) — emit raw
      flat.push({ kind: 'literal', bytes: segment });
      continue;
    }
    let j = 0;
    while (j < segment.length) {
      const ch = segment[j]!;
      if (ch === '(' || ch === '[') {
        flat.push(ch);
        j++;
        continue;
      }
      if (ch === ')' || ch === ']') {
        flat.push(ch);
        j++;
        continue;
      }
      if (ch === '"') {
        const [str, next] = parseQuoted(segment, j);
        flat.push(str);
        j = next;
        continue;
      }
      if (ch === ' ') {
        j++;
        continue;
      }
      if (ch === '{') {
        const rest = segment.slice(j);
        const m = /^\{(\d+)\}$/.exec(rest);
        if (m !== null && i + 1 < segments.length && typeof segments[i + 1] !== 'string') {
          // literal announcement → the next segment IS the value
          flat.push({ kind: 'literal', bytes: segments[i + 1] as Uint8Array });
          i++;
          j = 0;
          break; // continue scanning in the segment AFTER the literal
        }
      }
      // plain word (stops at whitespace, list delimiters and quotes)
      let word = '';
      while (j < segment.length && !' ()[]"'.includes(segment[j]!)) {
        word += segment[j]!;
        j++;
      }
      flat.push(atomOf(word));
    }
  }
  // Phase 2: build the nested list structure with a stack (unbalanced input
  // from misbehaving servers degrades by nesting the remainder).
  const stack: ImapAtom[][] = [[]];
  for (const token of flat) {
    if (token === '(' || token === '[') {
      stack.push([]);
      continue;
    }
    if (token === ')' || token === ']') {
      const list = stack.pop() ?? [];
      const top = stack[stack.length - 1];
      if (top === undefined) {
        stack.push(list);
        continue;
      }
      top.push(list);
      continue;
    }
    stack[stack.length - 1]!.push(token);
  }
  while (stack.length > 1) {
    // unbalanced: fold the innermost dangling list into its parent
    const inner = stack.pop()!;
    const parent = stack[stack.length - 1]!;
    parent.push(inner);
  }
  return stack[0]!;
}

/** Parse a quoted string starting at `quote`; returns [string, index-after-quote]. */
function parseQuoted(text: string, quote: number): [string, number] {
  let i = quote + 1;
  let out = '';
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === '\\' && i + 1 < text.length) {
      out += text[i + 1]!;
      i += 2;
      continue;
    }
    if (ch === '"') {
      return [out, i + 1];
    }
    out += ch;
    i++;
  }
  return [out, i]; // unterminated: best effort
}

/** Convert a bare word into number / NIL / string. */
function atomOf(word: string): ImapAtom {
  if (word === 'NIL') return null;
  if (/^-?\d+$/.test(word)) return Number(word);
  return word;
}

/* ------------------------------------------------------------------ */
/* Response classification                                             */
/* ------------------------------------------------------------------ */

/** Classify one logical line into untagged / tagged / continuation. */
export function classifyImapLine(line: ImapRawLine): ImapResponse | null {
  const first = line.segments[0];
  if (typeof first !== 'string') return null;
  if (first.startsWith('+')) {
    return { kind: 'continuation', data: first.slice(1).trim(), line };
  }
  const tokens = tokenizeImapLine(line);
  if (first.startsWith('*')) {
    // tokens[0] is the '*' prefix text (may be empty string when the line
    // begins directly with '*'); rebuild: strip the star from the text
    return { kind: 'untagged', tokens, line };
  }
  const tagMatch = /^([A-Za-z0-9.]+)\s+(.*)$/s.exec(first);
  if (tagMatch !== null && /^[A-Za-z0-9.]+$/.test(tagMatch[1]!)) {
    const tag = tagMatch[1]!;
    const rest = tagMatch[2]!;
    const statusMatch = /^(OK|NO|BAD)\b\s*(.*)$/s.exec(rest);
    if (statusMatch !== null) {
      return {
        kind: 'tagged',
        tag,
        status: statusMatch[1] as 'OK' | 'NO' | 'BAD',
        text: statusMatch[2]!,
        tokens,
        line,
      };
    }
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Untagged response readers                                           */
/* ------------------------------------------------------------------ */

/** A mailbox entry from LIST. */
export interface ImapMailbox {
  name: string;
  delimiter: string;
  flags: string[];
  hasChildren: boolean;
}

/** Parse `* LIST (\HasNoChildren) "/" "INBOX"` style tokens. */
export function parseListTokens(tokens: readonly ImapAtom[]): ImapMailbox | null {
  // tokens: ['*', 'LIST', [flags], delim, name?]
  if (tokens.length < 4) return null;
  const maybeFlags = tokens[2];
  if (!Array.isArray(maybeFlags)) return null;
  const flags = maybeFlags.map((f) => (typeof f === 'string' ? f : String(f)));
  const delim = tokens[3] === null ? '/' : String(tokens[3]);
  const nameToken = tokens[4];
  const name = nameToken === undefined || nameToken === null ? '' : String(nameToken);
  if (name.length === 0) return null;
  return {
    name,
    delimiter: delim,
    flags,
    hasChildren: flags.includes('\\HasChildren'),
  };
}

/** SELECT/EXISTS-state surfaced by untagged responses. */
export interface MailboxState {
  exists: number;
  recent: number;
  unseen: number | null;
  uidValidity: number | null;
  uidNext: number | null;
  highestModSeq: number | null;
}

/** Initial (empty) mailbox state. */
export function emptyMailboxState(): MailboxState {
  return { exists: 0, recent: 0, unseen: null, uidValidity: null, uidNext: null, highestModSeq: null };
}

/** Fold one untagged response into a mailbox state (RFC 3501 §7.3/7.4). */
export function foldUntaggedIntoMailboxState(state: MailboxState, response: ImapResponse): MailboxState {
  if (response.kind !== 'untagged') return state;
  const tokens = stripStar(response.tokens);
  if (tokens.length < 2) return state;
  const first = tokens[0]!;
  const second = tokens[1]!;
  if (first === 'OK' && Array.isArray(second)) {
    // `* OK [UIDVALIDITY 3857529045]`
    const code = second[0];
    const value = second[1];
    if (code === 'UIDVALIDITY' && typeof value === 'number') state.uidValidity = value;
    else if (code === 'UIDNEXT' && typeof value === 'number') state.uidNext = value;
    else if (code === 'UNSEEN' && typeof value === 'number') state.unseen = value;
    else if (code === 'HIGHESTMODSEQ' && typeof value === 'number') state.highestModSeq = value;
    return state;
  }
  if (typeof first === 'number') {
    if (second === 'EXISTS') state.exists = first;
    else if (second === 'RECENT') state.recent = first;
    return state;
  }
  return state;
}

/** Strip a leading '*' atom from untagged tokens. */
export function stripStar(tokens: readonly ImapAtom[]): ImapAtom[] {
  if (tokens.length > 0 && tokens[0] === '*') return tokens.slice(1);
  // The first segment starts with '*' glued to the next word (e.g. "* OK");
  // the tokenizer produces the glued atom — split it here.
  if (tokens.length > 0 && typeof tokens[0] === 'string' && tokens[0].startsWith('*')) {
    const rest = tokens[0]!.slice(1);
    return rest.length > 0 ? [rest, ...tokens.slice(1)] : tokens.slice(1);
  }
  return [...tokens];
}

/** Parse `* SEARCH 2 5 9` into the UID list. */
export function parseSearchTokens(tokens: readonly ImapAtom[]): number[] {
  const clean = stripStar(tokens);
  if (clean.length < 1 || clean[0] !== 'SEARCH') return [];
  return clean.slice(1).filter((t): t is number => typeof t === 'number');
}

/** Fetch item keys we parse out of FETCH responses. */
export type FetchItem =
  | { key: 'UID'; value: number }
  | { key: 'FLAGS'; value: string[] }
  | { key: 'INTERNALDATE'; value: string }
  | { key: 'RFC822.SIZE'; value: number }
  | { key: 'ENVELOPE'; value: ImapEnvelope }
  | { key: 'BODYSTRUCTURE'; value: ImapAtom }
  | { key: 'LITERAL'; specifier: string; bytes: Uint8Array };

/** One FETCH response record. */
export interface ImapFetchRecord {
  sequenceNumber: number;
  items: FetchItem[];
}

/** An IMAP ENVELOPE parsed into header fields. */
export interface ImapEnvelope {
  date: string | null;
  subject: string | null;
  from: ImapAddress[] | null;
  sender: ImapAddress[] | null;
  replyTo: ImapAddress[] | null;
  to: ImapAddress[] | null;
  cc: ImapAddress[] | null;
  bcc: ImapAddress[] | null;
  inReplyTo: string | null;
  messageId: string | null;
}

/** One ENVELOPE address ((name adl mailbox host)). */
export interface ImapAddress {
  name: string | null;
  adl: string | null;
  mailbox: string | null;
  host: string | null;
}

/** Parse a `* 5 FETCH (...)` untagged response (with literals) into a record. */
export function parseFetchResponse(response: ImapResponse): ImapFetchRecord | null {
  if (response.kind !== 'untagged') return null;
  const tokens = stripStar(response.tokens);
  if (tokens.length < 3) return null;
  const seq = tokens[0];
  const marker = tokens[1];
  const list = tokens[2];
  if (typeof seq !== 'number' || marker !== 'FETCH' || !Array.isArray(list)) return null;
  const items: FetchItem[] = [];
  const normalized = normalizeFetchItems(list);
  let i = 0;
  while (i < normalized.length) {
    const key = normalized[i];
    if (typeof key !== 'string') {
      i++;
      continue;
    }
    const upper = key.toUpperCase();
    const value = normalized[i + 1];
    switch (upper) {
      case 'UID':
        if (typeof value === 'number') items.push({ key: 'UID', value });
        i += 2;
        continue;
      case 'FLAGS':
        if (Array.isArray(value)) items.push({ key: 'FLAGS', value: value.map((f) => String(f)) });
        i += 2;
        continue;
      case 'INTERNALDATE':
        if (typeof value === 'string') items.push({ key: 'INTERNALDATE', value });
        i += 2;
        continue;
      case 'RFC822.SIZE':
        if (typeof value === 'number') items.push({ key: 'RFC822.SIZE', value });
        i += 2;
        continue;
      case 'ENVELOPE':
        if (Array.isArray(value)) items.push({ key: 'ENVELOPE', value: parseEnvelope(value) });
        i += 2;
        continue;
      case 'BODYSTRUCTURE':
        if (value !== undefined && value !== null) items.push({ key: 'BODYSTRUCTURE', value });
        i += 2;
        continue;
      default:
        // BODY[...] / BODY.PEEK[...] — value is a literal token (possibly with
        // a `<start.count>` partial atom between key and literal)
        if (/^BODY(\.PEEK)?\[/.test(upper) && value !== undefined && isLiteral(value)) {
          items.push({ key: 'LITERAL', specifier: upper, bytes: value.bytes });
          i += 2;
          continue;
        }
        if (/^BODY(\.PEEK)?\[/.test(upper) && typeof value === 'string' && /^<\d+\.\d+>$/.test(value)) {
          // partial-fetch range: the literal follows the <a.b> atom
          const literal = normalized[i + 2];
          if (literal !== undefined && isLiteral(literal)) {
            items.push({ key: 'LITERAL', specifier: `${upper}${value}`, bytes: literal.bytes });
          }
          i += 3;
          continue;
        }
        if (/^BODY(\.PEEK)?\[/.test(upper)) {
          // non-literal (NIL or empty) body item — skip value
          i += 2;
          continue;
        }
        i++;
    }
  }
  return { sequenceNumber: seq, items };
}

/** Type guard for the literal token. */
function isLiteral(value: ImapAtom): value is ImapLiteralToken {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && (value as ImapLiteralToken).kind === 'literal';
}

/**
 * Merge BODY-section tokens back into specifier keys: the tokenizer parses
 * `BODY[HEADER.FIELDS (DATE FROM)]` as 'BODY' + list; FETCH semantics need
 * the key back as one string. `BODY[1.2]` → 'BODY[1.2]', `BODY[]` → 'BODY[]'.
 */
function normalizeFetchItems(list: readonly ImapAtom[]): ImapAtom[] {
  const out: ImapAtom[] = [];
  let i = 0;
  while (i < list.length) {
    const token = list[i];
    if ((token === 'BODY' || token === 'BODY.PEEK') && i + 1 < list.length && Array.isArray(list[i + 1])) {
      out.push(`${token}[${renderSection(list[i + 1] as ImapAtom[])}]`);
      i += 2;
      continue;
    }
    out.push(token);
    i++;
  }
  return out;
}

/** Render a section list back to its wire text (nested lists in parens). */
function renderSection(list: readonly ImapAtom[]): string {
  return list
    .map((t) => {
      if (Array.isArray(t)) return `(${renderSection(t)})`;
      if (t === null) return 'NIL';
      return String(t);
    })
    .join(' ');
}

/** Parse an ENVELOPE atom list into the typed shape. */
export function parseEnvelope(tokens: readonly ImapAtom[]): ImapEnvelope {
  const addrList = (raw: ImapAtom | undefined): ImapAddress[] | null => {
    if (raw === null || raw === undefined) return null;
    if (!Array.isArray(raw)) return null;
    const out: ImapAddress[] = [];
    for (const entry of raw) {
      if (!Array.isArray(entry)) continue;
      out.push({
        name: entry[0] === null ? null : String(entry[0]),
        adl: entry[1] === null ? null : String(entry[1]),
        mailbox: entry[2] === null ? null : String(entry[2]),
        host: entry[3] === null ? null : String(entry[3]),
      });
    }
    return out;
  };
  return {
    date: tokens[0] === null || tokens[0] === undefined ? null : String(tokens[0]),
    subject: tokens[1] === null || tokens[1] === undefined ? null : String(tokens[1]),
    from: addrList(tokens[2]),
    sender: addrList(tokens[3]),
    replyTo: addrList(tokens[4]),
    to: addrList(tokens[5]),
    cc: addrList(tokens[6]),
    bcc: addrList(tokens[7]),
    inReplyTo: tokens[8] === null || tokens[8] === undefined ? null : String(tokens[8]),
    messageId: tokens[9] === null || tokens[9] === undefined ? null : String(tokens[9]),
  };
}
