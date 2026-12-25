/**
 * Cross-device sync journal: an encrypted, append-only record of the state
 * changes this device wants its peers to know about.
 *
 * ## Shape
 *
 * One NDJSON file under the profile root:
 *
 *   <root>/sync-journal/journal.ndjson
 *
 * Each line is `{ v: 1, stream, seq, box }` where `box` is ciphercore's
 * AES-256-GCM sealed form of the entry body. `stream` and `seq` stay in the
 * clear because they are routing metadata (exchange cursors are per stream)
 * and they are bound into the AAD - editing either one fails authentication.
 * The body (`id, op, key, at, origin, payload?`) never touches disk in the
 * clear.
 *
 * ## Why per-stream sequence numbers
 *
 * Exchange cursors are per stream: two streams sync at very different rates,
 * and a global counter would force one stream's tail to be re-scanned to
 * reach another's head. Seqs are assigned at append time, are monotonic per
 * stream, and never regress - not across reloads, not across compaction
 * (counters are maxima, not lengths).
 *
 * ## Tombstone discipline
 *
 * A `delete` is a tombstone, never garbage: at equal timestamps a delete beats
 * a put everywhere in the merge, so dropping tombstones during compaction
 * would resurrect deleted state on the next exchange. Compaction keeps every
 * tombstone and only drops old puts beyond a per-stream bound.
 *
 * ## Compaction honesty
 *
 * Dropped records are summarized (stream, seq, id, op, key, at, origin - no
 * payloads) and hash-chained into a ledger stored as a sealed document. The
 * ledger proves what compaction removed without keeping it: "we deleted it"
 * becomes an attestable claim. `verifyCompactionLedger` recomputes the chain.
 *
 * ## Torn-tail tolerance
 *
 * A crash mid-append leaves a final line without its newline. That tail is
 * untrustworthy AND the next append would glue onto it, corrupting a good
 * record - so load truncates back to the last newline before continuing.
 * Lines that parse but fail authentication or shape are dropped and counted
 * (`stats().corrupt`); the counter is the alarm surface, never silenced.
 */
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { canonicalJson } from '@shared/contracts'
import { atomicWriteFile } from '../../atomic'
import { getPaths } from '../../paths'
import { newId } from '../../util'
import { SyncJournalError } from './errors'
import {
  chainDigest,
  deriveSyncJournalPurposeKey,
  openBytesFromText,
  sealBytesToText,
  SealedJsonFile,
  type SyncJournalKeySource
} from './crypto'

/* ── JSON value vocabulary ─────────────────────────────────────────────── */

/** A structurally JSON-safe value (what an entry payload may be). */
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }

const MAX_JSON_DEPTH = 32

/**
 * Structural JSON-safety check: finite numbers, plain objects and arrays
 * only, bounded depth (a hostile peer cannot hand us a 10,000-deep payload).
 */
export function isJsonValue(value: unknown, depth = 0): value is JsonValue {
  if (depth > MAX_JSON_DEPTH) return false
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) return value.every((item) => isJsonValue(item, depth + 1))
  if (typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value)
    if (prototype !== Object.prototype && prototype !== null) return false
    return Object.values(value as Record<string, unknown>).every((item) => isJsonValue(item, depth + 1))
  }
  return false
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/* ── Entry vocabulary ──────────────────────────────────────────────────── */

/** Stream names are app-defined labels: lowercase, kebab, bounded. */
export const SYNC_STREAM_PATTERN = /^[a-z][a-z0-9-]{0,47}$/

/** Device (origin) ids: bounded, no whitespace or separators that break cursors. */
export const DEVICE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/

/** Entry ids: bounded, URL-safe. */
const ENTRY_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/

export const MAX_ENTRY_KEY_CHARS = 256
export const MAX_ORIGIN_CHARS = 64
export const MAX_STREAM_CHARS = 48
/** Payload ceiling in canonical JSON bytes (a journal is a queue, not a blob store). */
export const DEFAULT_MAX_PAYLOAD_BYTES = 256 * 1024

/** What a caller supplies to append (seq and id are the journal's). */
export interface SyncEntryInput {
  readonly stream: string
  readonly op: 'put' | 'delete'
  readonly key: string
  readonly at: number
  readonly origin: string
  readonly payload?: JsonValue
}

/** A journaled, sequenced entry - the unit exchanged between devices. */
export interface SyncEntry {
  readonly id: string
  /** Per-stream monotonic sequence, assigned by the journal. */
  readonly seq: number
  readonly stream: string
  readonly op: 'put' | 'delete'
  readonly key: string
  /** Writer's epoch-ms timestamp (the merge's primary order key). */
  readonly at: number
  /** Writer's device id (the merge's tiebreak). */
  readonly origin: string
  readonly payload?: JsonValue
}

function checkStream(stream: unknown): string {
  if (typeof stream !== 'string' || !SYNC_STREAM_PATTERN.test(stream)) {
    throw new SyncJournalError(
      'syncJournal/invalid-entry',
      `stream must match ${String(SYNC_STREAM_PATTERN)} (got ${typeof stream === 'string' ? `"${stream.slice(0, 64)}"` : typeof stream})`,
      { field: 'stream' }
    )
  }
  return stream
}

function checkKey(key: unknown): string {
  if (typeof key !== 'string' || key.length === 0 || key.length > MAX_ENTRY_KEY_CHARS) {
    throw new SyncJournalError('syncJournal/invalid-entry', `key must be 1..${MAX_ENTRY_KEY_CHARS} characters`, {
      field: 'key'
    })
  }
  return key
}

function checkOrigin(origin: unknown): string {
  if (typeof origin !== 'string' || origin.length > MAX_ORIGIN_CHARS || !DEVICE_ID_PATTERN.test(origin)) {
    throw new SyncJournalError(
      'syncJournal/invalid-entry',
      `origin must be a device id matching ${String(DEVICE_ID_PATTERN)}`,
      { field: 'origin' }
    )
  }
  return origin
}

function checkAt(at: unknown): number {
  if (typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0) {
    throw new SyncJournalError('syncJournal/invalid-entry', 'at must be a non-negative safe integer (epoch ms)', {
      field: 'at'
    })
  }
  return at
}

function checkPayloadShape(op: 'put' | 'delete', payload: unknown): JsonValue | undefined {
  if (op === 'put') {
    if (payload === undefined) {
      throw new SyncJournalError('syncJournal/invalid-entry', 'put entries must carry a payload', { field: 'payload' })
    }
    if (!isJsonValue(payload)) {
      throw new SyncJournalError('syncJournal/invalid-entry', 'put payload is not structurally JSON-safe', {
        field: 'payload'
      })
    }
    return payload
  }
  if (payload !== undefined) {
    throw new SyncJournalError('syncJournal/invalid-entry', 'delete entries must not carry a payload (tombstone)', {
      field: 'payload'
    })
  }
  return undefined
}

function checkOp(op: unknown): 'put' | 'delete' {
  if (op !== 'put' && op !== 'delete') {
    throw new SyncJournalError('syncJournal/invalid-entry', 'op must be put or delete', { field: 'op' })
  }
  return op
}

/** Validate an append input and return the normalized fields (throws typed). */
export function normalizeEntryInput(input: SyncEntryInput, maxPayloadBytes = DEFAULT_MAX_PAYLOAD_BYTES): SyncEntryInput {
  if (!isRecord(input)) {
    throw new SyncJournalError('syncJournal/invalid-entry', 'entry input must be an object')
  }
  const stream = checkStream(input.stream)
  const op = checkOp(input.op)
  const key = checkKey(input.key)
  const at = checkAt(input.at)
  const origin = checkOrigin(input.origin)
  const payload = checkPayloadShape(op, input.payload)
  if (payload !== undefined) {
    const bytes = Buffer.byteLength(canonicalJson(payload), 'utf8')
    if (bytes > maxPayloadBytes) {
      throw new SyncJournalError(
        'syncJournal/invalid-entry',
        `payload is ${bytes} bytes, over the ${maxPayloadBytes}-byte ceiling`,
        { field: 'payload', bytes, maxPayloadBytes }
      )
    }
  }
  return { stream, op, key, at, origin, ...(payload !== undefined ? { payload } : {}) }
}

/**
 * Shape-check a full entry (id + seq included) - the guard used on anything
 * that came off the wire or off disk. Returns null on any violation; callers
 * decide whether that is a corrupt line or a refused batch.
 */
export function parseSyncEntry(value: unknown): SyncEntry | null {
  if (!isRecord(value)) return null
  const id = value['id']
  const seq = value['seq']
  const stream = value['stream']
  const op = value['op']
  const key = value['key']
  const at = value['at']
  const origin = value['origin']
  const payload = value['payload']
  if (typeof id !== 'string' || !ENTRY_ID_PATTERN.test(id)) return null
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq <= 0) return null
  if (typeof stream !== 'string' || !SYNC_STREAM_PATTERN.test(stream)) return null
  if (op !== 'put' && op !== 'delete') return null
  if (typeof key !== 'string' || key.length === 0 || key.length > MAX_ENTRY_KEY_CHARS) return null
  if (typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0) return null
  if (typeof origin !== 'string' || !DEVICE_ID_PATTERN.test(origin)) return null
  if (op === 'put') {
    if (payload === undefined || !isJsonValue(payload)) return null
  } else if (payload !== undefined) {
    return null
  }
  return {
    id,
    seq,
    stream,
    op,
    key,
    at,
    origin,
    ...(payload !== undefined ? { payload } : {})
  }
}

/* ── Compaction ledger ────────────────────────────────────────────────── */

/** Genesis digest of the compaction chain (no previous compaction). */
export const COMPACTION_GENESIS = '0'.repeat(64)

const COMPACTION_DOMAIN = 'selfimpulse/sync-journal/compaction-ledger'

/** Per-stream outcome of one compaction run. */
export interface CompactionStreamSummary {
  readonly stream: string
  readonly kept: number
  readonly dropped: number
}

/** One compaction run, hash-chained into the ledger. */
export interface CompactionLedgerEntry {
  readonly at: number
  readonly perStream: ReadonlyArray<CompactionStreamSummary>
  /** Digest of the previous entry (COMPACTION_GENESIS for the first). */
  readonly prevDigest: string
  /** Chain link over prevDigest and the dropped summaries. */
  readonly digest: string
  /** The dropped summaries themselves, so the digest is locally verifiable. */
  readonly dropped: ReadonlyArray<JsonValue>
}

interface CompactionLedgerDoc {
  readonly v: 1
  readonly entries: ReadonlyArray<CompactionLedgerEntry>
}

function isCompactionLedgerDoc(value: unknown): value is CompactionLedgerDoc {
  if (!isRecord(value) || value['v'] !== 1 || !Array.isArray(value['entries'])) return false
  return value['entries'].every((entry) => {
    if (!isRecord(entry)) return false
    if (typeof entry['at'] !== 'number' || !Number.isSafeInteger(entry['at'])) return false
    if (typeof entry['prevDigest'] !== 'string' || typeof entry['digest'] !== 'string') return false
    if (!Array.isArray(entry['perStream']) || !Array.isArray(entry['dropped'])) return false
    if (!entry['dropped'].every((item) => isJsonValue(item))) return false
    return entry['perStream'].every(
      (row) =>
        isRecord(row) &&
        typeof row['stream'] === 'string' &&
        typeof row['kept'] === 'number' &&
        typeof row['dropped'] === 'number'
    )
  })
}

/**
 * Recompute the ledger chain: the index of the first entry whose digest does
 * not match, or null when the whole chain verifies. Anyone holding the
 * decrypted ledger can prove what compaction removed without trusting the
 * journal that removed it.
 */
export function verifyCompactionLedger(entries: ReadonlyArray<CompactionLedgerEntry>): number | null {
  let previous = COMPACTION_GENESIS
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]
    if (entry === undefined || entry.prevDigest !== previous) return index
    if (chainDigest(COMPACTION_DOMAIN, previous, entry.dropped) !== entry.digest) return index
    previous = entry.digest
  }
  return null
}

/* ── Journal ──────────────────────────────────────────────────────────── */

/** Default compaction bound: keep the last 10_000 entries per stream. */
export const KEEP_PER_STREAM_DEFAULT = 10_000

/** One NDJSON line's clear-text envelope (the body is sealed). */
interface JournalLine {
  readonly v: 1
  readonly stream: string
  readonly seq: number
  readonly box: string
}

export interface SyncJournalOptions {
  /** Data root; defaults to the profile root (resolved lazily). */
  readonly rootDir?: string
  /** The master key for this journal family (vault-resolved in production). */
  readonly keySource: SyncJournalKeySource
  /** Epoch-ms clock for ledger stamps (default `Date.now`). */
  readonly clock?: () => number
  /** Entry id factory (default `sje_<uuid>`). */
  readonly idFactory?: () => string
  /** Compaction bound per stream (default 10_000). */
  readonly keepPerStream?: number
  /** Payload ceiling in canonical JSON bytes (default 256 KiB). */
  readonly maxPayloadBytes?: number
}

export interface SyncJournalLoadStats {
  /** Incomplete final lines truncated away. */
  readonly torn: number
  /** Lines that parsed but failed authentication or shape (dropped). */
  readonly corrupt: number
  readonly total: number
}

export interface StreamStats {
  readonly stream: string
  readonly count: number
  readonly lastSeq: number
}

export interface SyncJournalStats {
  readonly total: number
  readonly perStream: ReadonlyArray<StreamStats>
  readonly torn: number
  readonly corrupt: number
}

function entryAad(stream: string, seq: number): Uint8Array {
  return new TextEncoder().encode(`selfimpulse/sync-journal/entry/v1:${stream}:${seq}`)
}

/**
 * Append-only, encrypted, per-stream sequenced entry journal.
 *
 * Durability: `append()` resolves only after the line is fsynced. Sequence
 * numbers never regress, even across compaction and torn-tail repair: they
 * are maxima, not lengths.
 */
export class SyncJournal {
  private readonly rootDirOverride: string | undefined
  private readonly keySource: SyncJournalKeySource
  private readonly clock: () => number
  private readonly idFactory: () => string
  private readonly keepPerStream: number
  private readonly maxPayloadBytes: number
  private records: SyncEntry[] = []
  private counters = new Map<string, number>()
  private loaded = false
  private loadPromise: Promise<SyncJournalLoadStats> | null = null
  private tornCount = 0
  private corruptCount = 0
  private queue: Promise<unknown> = Promise.resolve()
  private ledgerFile: SealedJsonFile<CompactionLedgerDoc> | null = null

  constructor(options: SyncJournalOptions) {
    if (options === null || typeof options !== 'object') {
      throw new SyncJournalError('syncJournal/invalid-entry', 'SyncJournal needs an options object with a keySource')
    }
    if (options.keySource === undefined || typeof options.keySource.journalKey !== 'function') {
      throw new SyncJournalError('syncJournal/key-unavailable', 'SyncJournal needs a keySource with journalKey()')
    }
    if (options.rootDir !== undefined && (typeof options.rootDir !== 'string' || options.rootDir.length === 0)) {
      throw new SyncJournalError('syncJournal/invalid-entry', 'rootDir must be a non-empty string when given')
    }
    const keep = options.keepPerStream ?? KEEP_PER_STREAM_DEFAULT
    if (!Number.isSafeInteger(keep) || keep < 1) {
      throw new SyncJournalError('syncJournal/invalid-entry', 'keepPerStream must be a positive integer')
    }
    const maxPayload = options.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES
    if (!Number.isSafeInteger(maxPayload) || maxPayload < 1) {
      throw new SyncJournalError('syncJournal/invalid-entry', 'maxPayloadBytes must be a positive integer')
    }
    this.rootDirOverride = options.rootDir
    this.keySource = options.keySource
    this.clock = options.clock ?? (() => Date.now())
    this.idFactory = options.idFactory ?? (() => newId('sje'))
    this.keepPerStream = keep
    this.maxPayloadBytes = maxPayload
  }

  private rootDir(): string {
    return this.rootDirOverride ?? getPaths().root
  }

  private dir(): string {
    return join(this.rootDir(), 'sync-journal')
  }

  /** The NDJSON journal path (exposed for health checks and tests). */
  get journalPath(): string {
    return join(this.dir(), 'journal.ndjson')
  }

  /** The sealed compaction ledger path. */
  get ledgerPath(): string {
    return join(this.dir(), 'compaction-ledger.json')
  }

  private ledger(): SealedJsonFile<CompactionLedgerDoc> {
    if (this.ledgerFile === null) {
      this.ledgerFile = new SealedJsonFile<CompactionLedgerDoc>({
        path: this.ledgerPath,
        keySource: this.keySource,
        purpose: 'ledger',
        scope: 'compaction-ledger',
        isValid: isCompactionLedgerDoc
      })
    }
    return this.ledgerFile
  }

  private async entriesKey(): Promise<Uint8Array> {
    return deriveSyncJournalPurposeKey(await this.keySource.journalKey(), 'entries')
  }

  /**
   * Load once from disk: validate every line, drop torn/corrupt tails (with
   * repair) and rebuild per-stream counters as maxima. Idempotent.
   */
  async load(): Promise<SyncJournalLoadStats> {
    if (this.loaded) return { torn: this.tornCount, corrupt: this.corruptCount, total: this.records.length }
    if (this.loadPromise === null) {
      this.loadPromise = this.loadNow().finally(() => {
        this.loadPromise = null
      })
    }
    return this.loadPromise
  }

  private async loadNow(): Promise<SyncJournalLoadStats> {
    let torn = 0
    if (await this.repairTail()) torn = 1
    let text = ''
    try {
      text = await fs.readFile(this.journalPath, 'utf8')
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new SyncJournalError('syncJournal/journal-corrupt', 'the journal file cannot be read', {}, cause)
      }
    }
    const key = await this.entriesKey()
    const records: SyncEntry[] = []
    const counters = new Map<string, number>()
    const lastSeq = new Map<string, number>()
    let corrupt = 0
    for (const line of text.split('\n')) {
      if (line.trim().length === 0) continue
      const entry = this.decodeLine(line, key)
      if (entry === null) {
        corrupt += 1
        continue
      }
      const previous = lastSeq.get(entry.stream) ?? 0
      if (entry.seq <= previous) {
        // Duplicate or regressed sequence inside one stream: either a torn
        // replay or tampering. Never trusted, always counted.
        corrupt += 1
        continue
      }
      lastSeq.set(entry.stream, entry.seq)
      counters.set(entry.stream, entry.seq)
      records.push(entry)
    }
    this.records = records
    this.counters = counters
    this.tornCount = torn
    this.corruptCount = corrupt
    this.loaded = true
    return { torn, corrupt, total: records.length }
  }

  /** Decrypt + validate one line. Null means "corrupt, drop and count". */
  private decodeLine(line: string, key: Uint8Array): SyncEntry | null {
    let wire: unknown
    try {
      wire = JSON.parse(line)
    } catch {
      return null
    }
    if (!isRecord(wire) || wire['v'] !== 1) return null
    const stream = wire['stream']
    const seq = wire['seq']
    const box = wire['box']
    if (typeof stream !== 'string' || !SYNC_STREAM_PATTERN.test(stream)) return null
    if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq <= 0) return null
    if (typeof box !== 'string' || box.length === 0) return null
    let plain: Uint8Array
    try {
      plain = openBytesFromText(key, entryAad(stream, seq), box)
    } catch {
      return null
    }
    let body: unknown
    try {
      body = JSON.parse(new TextDecoder().decode(plain))
    } catch {
      return null
    }
    if (!isRecord(body)) return null
    // The clear-text header is authoritative (it is what the AAD bound);
    // a body that also claims stream/seq can never override it.
    return parseSyncEntry({ ...body, stream, seq })
  }

  /** Truncate an incomplete final line back to the last newline. */
  private async repairTail(): Promise<boolean> {
    let text: string
    try {
      text = await fs.readFile(this.journalPath, 'utf8')
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw new SyncJournalError('syncJournal/journal-corrupt', 'the journal file cannot be read', {}, cause)
    }
    if (text.length === 0 || text.endsWith('\n')) return false
    const cut = text.lastIndexOf('\n') + 1
    try {
      const handle = await fs.open(this.journalPath, 'r+')
      try {
        await handle.truncate(cut)
        await handle.sync()
      } finally {
        await handle.close()
      }
    } catch (cause) {
      throw new SyncJournalError('syncJournal/journal-corrupt', 'could not repair the torn journal tail', {}, cause)
    }
    return true
  }

  /** Seal one entry into its persisted line. */
  private async encodeLine(entry: SyncEntry, key: Uint8Array): Promise<string> {
    const body: Record<string, unknown> = {
      id: entry.id,
      op: entry.op,
      key: entry.key,
      at: entry.at,
      origin: entry.origin
    }
    if (entry.payload !== undefined) body['payload'] = entry.payload
    const box = sealBytesToText(key, entryAad(entry.stream, entry.seq), new TextEncoder().encode(canonicalJson(body)))
    const line: JournalLine = { v: 1, stream: entry.stream, seq: entry.seq, box }
    return `${JSON.stringify(line)}\n`
  }

  /** fsync'd single-line append (the durability contract). */
  private async appendLine(line: string): Promise<void> {
    try {
      await fs.mkdir(this.dir(), { recursive: true })
      const handle = await fs.open(this.journalPath, 'a')
      try {
        await handle.writeFile(line, 'utf8')
        await handle.sync()
      } finally {
        await handle.close()
      }
    } catch (cause) {
      throw new SyncJournalError('syncJournal/journal-write-failed', 'the journal append did not reach disk', {}, cause)
    }
  }

  /**
   * Append one entry: validate, assign the next per-stream seq and an id,
   * seal, fsync. On any storage failure the in-memory state is untouched -
   * the journal never claims a record it could not persist.
   */
  async append(input: SyncEntryInput): Promise<SyncEntry> {
    return this.enqueue(async () => {
      await this.load()
      const normalized = normalizeEntryInput(input, this.maxPayloadBytes)
      const seq = (this.counters.get(normalized.stream) ?? 0) + 1
      const entry: SyncEntry = { id: this.idFactory(), seq, ...normalized }
      if (parseSyncEntry(entry) === null) {
        throw new SyncJournalError('syncJournal/invalid-entry', 'the id factory produced an invalid entry id', {
          id: entry.id
        })
      }
      const line = await this.encodeLine(entry, await this.entriesKey())
      await this.appendLine(line)
      this.records.push(entry)
      this.counters.set(entry.stream, seq)
      return entry
    })
  }

  /** Per-stream highest assigned seq (a snapshot). */
  cursor(): Record<string, number> {
    const out: Record<string, number> = {}
    for (const stream of [...this.counters.keys()].sort()) out[stream] = this.counters.get(stream) as number
    return out
  }

  /** Every loaded entry, journal order (call `load()` first). */
  all(): ReadonlyArray<SyncEntry> {
    return this.records.map((entry) => ({ ...entry }))
  }

  /**
   * Entries with `seq > cursors[stream]`, in journal order. This is the
   * exchange pull: a cursor of 0 means "everything".
   */
  exportSince(cursors: Readonly<Record<string, number>> = {}): ReadonlyArray<SyncEntry> {
    const out: SyncEntry[] = []
    for (const entry of this.records) {
      const since = cursors[entry.stream] ?? 0
      if (entry.seq > since) out.push({ ...entry })
    }
    return out
  }

  /** Health snapshot: counts, per-stream last seq, torn/corrupt counters. */
  stats(): SyncJournalStats {
    const streams = new Set<string>([...this.counters.keys(), ...this.records.map((entry) => entry.stream)])
    const perStream: StreamStats[] = [...streams].sort().map((stream) => ({
      stream,
      count: this.records.filter((entry) => entry.stream === stream).length,
      lastSeq: this.counters.get(stream) ?? 0
    }))
    return { total: this.records.length, perStream, torn: this.tornCount, corrupt: this.corruptCount }
  }

  /**
   * Compact: keep every tombstone plus the most recent `keepPerStream`
   * entries per stream, rewrite the journal atomically, then append a
   * hash-chained ledger entry proving what was dropped. Sequence counters do
   * not regress. The data rewrite happens before the ledger write, so a
   * ledger digest always refers to a compaction that fully happened.
   */
  async compact(): Promise<CompactionLedgerEntry> {
    return this.enqueue(async () => {
      await this.load()
      const perStreamRecords = new Map<string, SyncEntry[]>()
      for (const entry of this.records) {
        const list = perStreamRecords.get(entry.stream) ?? []
        list.push(entry)
        perStreamRecords.set(entry.stream, list)
      }
      const firstKeptIndex = new Map<string, number>()
      for (const [stream, list] of perStreamRecords) {
        firstKeptIndex.set(stream, Math.max(0, list.length - this.keepPerStream))
      }
      const seenIndex = new Map<string, number>()
      const kept: SyncEntry[] = []
      const dropped: SyncEntry[] = []
      for (const entry of this.records) {
        const index = seenIndex.get(entry.stream) ?? 0
        seenIndex.set(entry.stream, index + 1)
        const inTail = index >= (firstKeptIndex.get(entry.stream) ?? 0)
        if (inTail || entry.op === 'delete') kept.push(entry)
        else dropped.push(entry)
      }
      const perStream: CompactionStreamSummary[] = [...perStreamRecords.keys()].sort().map((stream) => {
        const total = perStreamRecords.get(stream)?.length ?? 0
        const keptCount = kept.filter((entry) => entry.stream === stream).length
        return { stream, kept: keptCount, dropped: total - keptCount }
      })
      const ledgerDoc = (await this.ledger().read()) ?? { v: 1 as const, entries: [] }
      const previousDigest =
        ledgerDoc.entries.length === 0 ? COMPACTION_GENESIS : (ledgerDoc.entries[ledgerDoc.entries.length - 1]?.digest ?? COMPACTION_GENESIS)
      const summaries: JsonValue[] = dropped.map((entry) => ({
        stream: entry.stream,
        seq: entry.seq,
        id: entry.id,
        op: entry.op,
        key: entry.key,
        at: entry.at,
        origin: entry.origin
      }))
      const entry: CompactionLedgerEntry = {
        at: this.clock(),
        perStream,
        prevDigest: previousDigest,
        digest: chainDigest(COMPACTION_DOMAIN, previousDigest, summaries),
        dropped: summaries
      }
      // Rewrite the journal atomically first (tmp + fsync + rename): a crash
      // leaves either the old or the new file, never a blend.
      const key = await this.entriesKey()
      let text = ''
      for (const record of kept) text += await this.encodeLine(record, key)
      try {
        await atomicWriteFile(this.journalPath, text)
      } catch (cause) {
        throw new SyncJournalError('syncJournal/compaction-failed', 'the compacted journal could not be written', {}, cause)
      }
      this.records = kept
      try {
        await this.ledger().write({ v: 1, entries: [...ledgerDoc.entries, entry] })
      } catch (cause) {
        throw new SyncJournalError('syncJournal/compaction-failed', 'the compaction ledger could not be written', {}, cause)
      }
      return entry
    })
  }

  /** The compaction ledger entries (empty before the first compaction). */
  async compactionLedger(): Promise<ReadonlyArray<CompactionLedgerEntry>> {
    const doc = await this.ledger().read()
    return doc?.entries ?? []
  }

  private enqueue<R>(operation: () => Promise<R>): Promise<R> {
    const run = this.queue.then(operation, operation)
    this.queue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }
}
