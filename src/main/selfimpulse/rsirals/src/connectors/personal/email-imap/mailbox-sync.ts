/**
 * Mailbox sync over the IMAP client: UIDVALIDITY/UIDNEXT change detection
 * (a UIDVALIDITY flip invalidates every cached UID — surfaced as a reset),
 * new-UID discovery past the last-seen UID, expunge detection (cached UIDs
 * missing from UID SEARCH ALL) and flag-change diffing (\Seen transitions).
 * New messages are fetched with ENVELOPE + BODYSTRUCTURE + their first text
 * part, parsed through the suite's shared MIME engine into NormalizedRecords.
 */
import type { ImapClient, ImapMessageSummary } from './imap-client.js';
import { findFirstTextPart, findHtmlPart } from './bodystructure.js';
import { parseRfc2822Message, type ParsedEmail } from '../gmail/mime.js';
import { NormalizedRecordSchema, type NormalizedRecord, type RecordActor } from '../../core/schemas/record.js';

/** Per-mailbox sync state (persisted through the cursor store by callers). */
export interface MailboxSyncState {
  mailbox: string;
  /** UIDVALIDITY of the session the cached UIDs belong to. */
  uidValidity: number | null;
  /** Highest UID processed (messages are fetched UID > highestUid). */
  highestUid: number | null;
  /** Cached UIDs (expunge detection). */
  knownUids: number[];
  /** Cached flags per UID (flag-change detection, \Seen transitions). */
  flagsByUid: Record<string, string[]>;
}

/** One sync's diff against a prior state. */
export interface MailboxDiff {
  /** UIDVALIDITY changed — cached UIDs are void; a full resync is required. */
  reset: boolean;
  /** UIDs present now but not in the state (new mail). */
  newUids: number[];
  /** Cached UIDs no longer present (expunged). */
  expungedUids: number[];
  /** UIDs whose flags changed since the cached snapshot. */
  flagChanges: Array<{ uid: number; flags: string[] }>;
  /** Mailbox snapshot after the diffing SELECT. */
  snapshot: { uidValidity: number | null; uidNext: number | null; exists: number; recent: number };
}

/** Initial (cold) sync state for a mailbox. */
export function initialSyncState(mailbox: string): MailboxSyncState {
  return { mailbox, uidValidity: null, highestUid: null, knownUids: [], flagsByUid: {} };
}

/** Whether a state has ever synced (cold-start detection). */
export function isCold(state: MailboxSyncState): boolean {
  return state.uidValidity === null || state.knownUids.length === 0;
}

/** Cap on flag-diff FETCH breadth (the most recent UIDs are checked). */
const MAX_FLAG_DIFF_UIDS = 500;

/**
 * Diff a mailbox against a state: SELECT (or EXAMINE) the mailbox, UID SEARCH
 * ALL, then compare. On UIDVALIDITY change the diff is a `reset` (all cached
 * UIDs dropped); otherwise newUids/expungedUids/flagChanges are computed.
 */
export async function diffMailbox(client: ImapClient, state: MailboxSyncState, signal?: AbortSignal): Promise<MailboxDiff> {
  const selected = await client.select(state.mailbox, signal);
  const snapshot = {
    uidValidity: selected.uidValidity,
    uidNext: selected.uidNext,
    exists: selected.exists,
    recent: selected.recent,
  };
  const currentUids = await client.uidSearch('ALL', signal);
  if (selected.uidValidity !== null && state.uidValidity !== null && selected.uidValidity !== state.uidValidity) {
    // RFC 3501 §2.3.1.1: UIDs are only stable within one UIDVALIDITY
    return { reset: true, newUids: [...currentUids], expungedUids: [], flagChanges: [], snapshot };
  }
  const known = new Set(state.knownUids);
  const current = new Set(currentUids);
  const newUids = currentUids.filter((uid) => !known.has(uid));
  const expungedUids = state.knownUids.filter((uid) => !current.has(uid));
  // flag diff: compare the cached flags of surviving UIDs (recent window)
  const surviving = currentUids.filter((uid) => known.has(uid)).slice(-MAX_FLAG_DIFF_UIDS);
  const flagChanges: Array<{ uid: number; flags: string[] }> = [];
  if (surviving.length > 0) {
    const summaries = await client.uidFetch(surviving, { flags: true }, signal);
    for (const summary of summaries) {
      const before = state.flagsByUid[String(summary.uid)] ?? [];
      if (!sameFlags(before, summary.flags)) {
        flagChanges.push({ uid: summary.uid, flags: summary.flags });
      }
    }
  }
  return { reset: false, newUids, expungedUids, flagChanges, snapshot };
}

/** Fold a diff into a state (pure — returns the next state). */
export function applyDiff(state: MailboxSyncState, diff: MailboxDiff): MailboxSyncState {
  if (diff.reset) {
    return {
      mailbox: state.mailbox,
      uidValidity: diff.snapshot.uidValidity,
      highestUid: diff.newUids.length > 0 ? Math.max(...diff.newUids) : null,
      knownUids: [...diff.newUids],
      flagsByUid: {},
    };
  }
  const current = new Set(state.knownUids);
  for (const uid of diff.expungedUids) current.delete(uid);
  for (const uid of diff.newUids) current.add(uid);
  const flagsByUid: Record<string, string[]> = { ...state.flagsByUid };
  for (const uid of diff.expungedUids) delete flagsByUid[String(uid)];
  for (const change of diff.flagChanges) flagsByUid[String(change.uid)] = change.flags;
  const allUids = [...current];
  return {
    mailbox: state.mailbox,
    uidValidity: diff.snapshot.uidValidity ?? state.uidValidity,
    highestUid: allUids.length > 0 ? Math.max(...allUids) : state.highestUid,
    knownUids: allUids,
    flagsByUid,
  };
}

/** Serialize a sync state (cursor-store payload). */
export function encodeSyncState(state: MailboxSyncState): string {
  return JSON.stringify(state);
}

/** Parse a sync state (cursor-store payload); null on corruption. */
export function decodeSyncState(raw: string): MailboxSyncState | null {
  try {
    const parsed = JSON.parse(raw) as Partial<MailboxSyncState>;
    if (typeof parsed.mailbox !== 'string') return null;
    return {
      mailbox: parsed.mailbox,
      uidValidity: typeof parsed.uidValidity === 'number' ? parsed.uidValidity : null,
      highestUid: typeof parsed.highestUid === 'number' ? parsed.highestUid : null,
      knownUids: Array.isArray(parsed.knownUids) ? parsed.knownUids.filter((u) => typeof u === 'number') : [],
      flagsByUid: parsed.flagsByUid !== null && typeof parsed.flagsByUid === 'object' ? (parsed.flagsByUid as Record<string, string[]>) : {},
    };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* message fetching                                                    */
/* ------------------------------------------------------------------ */

/** One fetched message: summary + parsed email (text/html bodies, attachments). */
export interface FetchedMail {
  summary: ImapMessageSummary;
  email: ParsedEmail;
}

/**
 * Fetch full messages for a UID window: metadata + structure first, then the
 * first text part (and the HTML part when present) via BODY.PEEK literals.
 */
export async function fetchMessages(client: ImapClient, uids: readonly number[], signal?: AbortSignal): Promise<FetchedMail[]> {
  if (uids.length === 0) return [];
  const summaries = await client.uidFetch(
    uids,
    { envelope: true, bodyStructure: true, flags: true, internalDate: true, size: true },
    signal,
  );
  const out: FetchedMail[] = [];
  for (const summary of summaries) {
    let raw = '';
    if (summary.bodyStructure !== null) {
      const textPart = findFirstTextPart(summary.bodyStructure);
      const htmlPart = findHtmlPart(summary.bodyStructure);
      const sections: string[] = [];
      if (textPart !== null && textPart.partNumber.length > 0) sections.push(textPart.partNumber);
      if (htmlPart !== null && htmlPart.partNumber.length > 0) sections.push(htmlPart.partNumber);
      for (const section of sections) {
        const bytes = await client.fetchBodyPart(summary.uid, section, signal);
        if (bytes === null) continue;
        const part = section === textPart?.partNumber ? textPart : htmlPart;
        const decoded = decodeSection(bytes, part?.encoding ?? null, part?.charset ?? null);
        raw += raw.length > 0 ? `\r\n${decoded}` : decoded;
      }
    }
    const email = parseEmail(summary, raw);
    out.push({ summary, email });
  }
  return out;
}

/** Map one fetched message into the unified 'note' record envelope. */
export function fetchedMailToRecord(mail: FetchedMail, platform = 'email-imap'): NormalizedRecord {
  const { summary, email } = mail;
  const at = email.date ?? parseInternalDate(summary.internalDate) ?? 0;
  const from = email.from !== null ? actorOf(email.from.name, email.from.email) : null;
  const record: NormalizedRecord = {
    id: `uid/${summary.uid}`,
    platform,
    kind: 'note',
    title: email.subject,
    description: email.text,
    status: summary.flags.includes('\\Seen') ? 'done' : 'open',
    priority: summary.flags.includes('\\Flagged') ? 'high' : 'none',
    assignees: email.to.map((a) => actorOf(a.name, a.email)).filter((a): a is RecordActor => a !== null),
    reporter: from,
    labels: summary.flags.filter((f) => f !== '\\Seen' && f !== '\\Recent'),
    parentId: null,
    url: null,
    attachments: email.attachments.map((att, idx) => ({
      id: `${summary.uid}-att-${idx}`,
      filename: att.filename,
      mimeType: att.mimeType,
      kind: 'file' as const,
      sizeBytes: att.sizeBytes,
      url: null,
      uploadRef: null,
      width: null,
      height: null,
      durationMs: null,
      thumbnailUrl: null,
      title: att.filename,
      description: null,
    })),
    timing: null,
    createdAt: at,
    updatedAt: at,
    deletedAt: null,
    version: 1,
    fields: {
      uid: summary.uid,
      messageIdHeader: email.messageId,
      inReplyTo: email.inReplyTo,
      flags: [...summary.flags],
      unread: !summary.flags.includes('\\Seen'),
      internalDate: summary.internalDate,
      sizeBytes: summary.sizeBytes,
      html: email.html,
      from: from?.email ?? null,
      to: email.to.map((a) => a.email),
      cc: email.cc.map((a) => a.email),
    },
  };
  const parsed = NormalizedRecordSchema.safeParse(record);
  if (!parsed.success) {
    // never surfaced with broken envelopes: fail loud at the boundary
    throw new Error(`email-imap record mapping failed for uid ${summary.uid}`);
  }
  return parsed.data;
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

/** Build the parsed email for a summary (bodies already fetched into `raw`). */
function parseEmail(summary: ImapMessageSummary, raw: string): ParsedEmail {
  const env = summary.envelope;
  if (env !== null) {
    // reconstruct a minimal RFC 2822 view honoring the ENVELOPE + fetched parts
    const lines: string[] = [];
    if (env.date !== null) lines.push(`Date: ${env.date}`);
    if (env.subject !== null) lines.push(`Subject: ${env.subject}`);
    const address = (label: string, addrs: typeof env.from): void => {
      if (addrs === null || addrs.length === 0) return;
      const rendered = addrs
        .map((a) => (a.name !== null && a.mailbox !== null ? `"${a.name}" <${a.mailbox}${a.host !== null ? `@${a.host}` : ''}>` : `${a.mailbox ?? ''}${a.host !== null ? `@${a.host}` : ''}`))
        .filter((s) => s.length > 0)
        .join(', ');
      if (rendered.length > 0) lines.push(`${label}: ${rendered}`);
    };
    address('From', env.from);
    address('To', env.to);
    address('Cc', env.cc);
    if (env.messageId !== null) lines.push(`Message-ID: ${env.messageId}`);
    if (env.inReplyTo !== null) lines.push(`In-Reply-To: ${env.inReplyTo}`);
    lines.push('Content-Type: text/plain; charset="utf-8"');
    lines.push('');
    lines.push(raw);
    const parsed = parseRfc2822Message(lines.join('\r\n'));
    // ENVELOPE is authoritative when the body lacked headers
    if (parsed.subject.length === 0 && env.subject !== null) parsed.subject = env.subject;
    if (parsed.messageId === null && env.messageId !== null) parsed.messageId = env.messageId;
    if (parsed.inReplyTo === null && env.inReplyTo !== null) parsed.inReplyTo = env.inReplyTo;
    return parsed;
  }
  return parseRfc2822Message(raw);
}

/** Decode a fetched body section per its encoding/charset into text. */
function decodeSection(bytes: Uint8Array, encoding: string | null, charset: string | null): string {
  // base64 sections decode through the shared MIME engine by re-parsing a
  // minimal part — keeps all encoding logic in one place
  const encodingHeader = encoding !== null ? `Content-Transfer-Encoding: ${encoding}\r\n` : '';
  const charsetHeader = charset !== null ? `Content-Type: text/plain; charset="${charset}"\r\n` : '';
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  const fakePart = `${charsetHeader}${encodingHeader}\r\n${text}`;
  const parsed = parseRfc2822Message(fakePart);
  return parsed.text;
}

/** Parse an IMAP INTERNALDATE ("05-Feb-2026 12:34:56 +0100") into epoch ms. */
export function parseInternalDate(value: string | null): number | null {
  if (value === null) return null;
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})\s+(\d{2}):(\d{2}):(\d{2})\s+([+-]\d{4})$/.exec(value.trim());
  if (m === null) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  const months: Record<string, number> = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
  const month = months[m[2]!] ?? 0;
  const tz = m[7]!;
  const tzMinutes = Number(tz.slice(1, 3)) * 60 + Number(tz.slice(3, 5));
  const tzOffsetMs = (tz.startsWith('-') ? -1 : 1) * tzMinutes * 60_000;
  const utc = Date.UTC(Number(m[3]), month, Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6]));
  return utc - tzOffsetMs;
}

/** Address → RecordActor. */
function actorOf(name: string | null, email: string): RecordActor | null {
  if (email.length === 0) return null;
  return { platformUserId: email, displayName: name, email };
}

/** Set-equal flag comparison. */
function sameFlags(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((f) => set.has(f));
}
