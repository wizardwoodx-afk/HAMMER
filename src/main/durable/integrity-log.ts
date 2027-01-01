/**
 * SelfImpulse — the tamper-evident append-only integrity log.
 *
 * A hash chain over JSON lines: entry n's chain hash is
 * `SHA-256('si.ilog.entry.v1\0' + H(n-1) + '\0' + canonicalBody(n))`, with
 * `H(0) = SHA-256('si.ilog.genesis.v1\0' + logId)`. Flipping one bit of any
 * seq, timestamp, kind or payload breaks every hash after it, and deleting
 * or reordering entries breaks seq continuity — there is no local edit that
 * still verifies.
 *
 * Files of one log, inside its directory (`name` prefixes everything):
 *
 * ```text
 * <name>-<gen>.jsonl        active chain file (generation-numbered)
 * <name>-snap-<gen>.jsonl    immutable snapshot of a compacted generation
 * <name>-anchors.jsonl      HMAC anchors over seq ranges
 * ```
 *
 * Chain file format: a header line
 * `{"t":"h","v":1,"logId":"<hex32>","carry":"<hex64>","seq":<last seq>}`
 * followed by one line per entry
 * `{"seq":n,"at":ms,"kind":"…","p":"<base64 payload>","h":"<chain hash>"}`.
 * The carried hash + seq let a rotated file continue the chain across
 * compactions; snapshots keep compacted history verifiable forever.
 *
 * Anchor file format: a header line, then
 * `{"from":n,"to":m,"at":"<chain hash>","tag":"<hmac>"}` where
 * `tag = HMAC-SHA256(anchorKey, domain || logId || from || to || at)`.
 * Anchors are the anchored equivalent of a signature without bringing key
 * management into this layer: the key comes from the caller (typically
 * sealed inside a vault).
 *
 * Crash discipline: a partial record at EOF (crash mid-write) is a torn tail
 * and is truncated at open. A mid-file chain mismatch is NOT a torn tail: it
 * is suspected tampering, the file is left untouched as evidence, and
 * verification reports the first bad seq.
 *
 * Public surface: `IntegrityLog`, `IntegrityLogOptions`, `IntegrityEntry`,
 * `OpenReport`, `ChainVerifyResult`, `AnchorInfo`, `AnchorVerifyResult`,
 * `CompactInfo`, `entryChainHash`, `genesisChainHash`.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { open, readFile, readdir, rename } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { join, basename } from 'node:path'
import { SelfImpulseError } from '@shared/sovereign'
import { stableStringify } from '../sovereign-support/contracts'
import { assertNonEmptyString, ensureDir, fsyncDir, isNodeError, isRecord, storageWriteError } from '../sovereign-support/fs-utils'

// ---------------------------------------------------------------------------
// Format constants
// ---------------------------------------------------------------------------

/** Header version of chain files. */
export const ILOG_VERSION = 1
/** Max UTF-8 bytes of an entry kind. */
export const ILOG_MAX_KIND_BYTES = 64
/** Max bytes of an entry payload. */
export const ILOG_MAX_PAYLOAD_BYTES = 1024 * 1024
/** Default read cap of one chain file. */
export const ILOG_DEFAULT_MAX_FILE_BYTES = 256 * 1024 * 1024

const GEN_SUFFIX_RE = /^(\d{6})\.jsonl$/
const HEX64_RE = /^[0-9a-f]{64}$/

// ---------------------------------------------------------------------------
// Chain hashing
// ---------------------------------------------------------------------------

/** The entry body that the chain hash covers (canonical, newline-free). */
function entryBody(seq: number, at: number, kind: string, payloadBase64: string): string {
  return stableStringify({ seq, at, kind, p: payloadBase64 })
}

/** Genesis chain value of a log identity. */
export function genesisChainHash(logId: Uint8Array): string {
  return createHash('sha256').update(`si.ilog.genesis.v1\0${Buffer.from(logId).toString('hex')}`, 'utf8').digest('hex')
}

/** The chain hash of one entry, given the previous chain hash. */
export function entryChainHash(prevHash: string, body: string): string {
  return createHash('sha256').update(`si.ilog.entry.v1\0${prevHash}\0${body}`, 'utf8').digest('hex')
}

/** Constant-time comparison of two hex strings (length mismatch is false). */
function hexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  const left = Buffer.from(a, 'hex')
  const right = Buffer.from(b, 'hex')
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

// ---------------------------------------------------------------------------
// Entry records
// ---------------------------------------------------------------------------

/** One parsed chain entry. */
export interface IntegrityEntry {
  seq: number
  at: number
  kind: string
  payload: Uint8Array
  /** Canonical body string the chain hash covers. */
  body: string
  /** Stored chain hash (hex). */
  chainHash: string
}

interface ChainRecord {
  seq: number
  at: number
  kind: string
  p: string
  h: string
}

/** Parse + validate one entry line; throws STORAGE_CORRUPT. */
function parseEntryLine(line: string): ChainRecord {
  let parsed: unknown
  try {
    parsed = JSON.parse(line) as unknown
  } catch {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'integrity entry is not valid JSON')
  }
  if (!isRecord(parsed)) throw new SelfImpulseError('STORAGE_CORRUPT', 'integrity entry must be an object')
  const { seq, at, kind, p, h } = parsed
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 1) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'integrity entry has an invalid seq')
  }
  if (typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'integrity entry has an invalid timestamp')
  }
  if (typeof kind !== 'string' || kind.length === 0 || Buffer.byteLength(kind, 'utf8') > ILOG_MAX_KIND_BYTES) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'integrity entry has an invalid kind')
  }
  if (typeof p !== 'string' || Buffer.from(p, 'base64').toString('base64') !== p) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'integrity entry payload is not canonical base64')
  }
  if (typeof h !== 'string' || !HEX64_RE.test(h)) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'integrity entry has an invalid chain hash')
  }
  return { seq, at, kind, p, h }
}

// ---------------------------------------------------------------------------
// Chain file parsing
// ---------------------------------------------------------------------------

/** Why a chain file stopped parsing. */
export type IlogStopReason = 'clean-eof' | 'torn-tail' | 'chain-mismatch' | 'seq-discontinuity' | 'bad-entry'

/** One parsed chain file. */
export interface ParsedChainFile {
  path: string
  logId: string
  carry: string
  headerSeq: number
  entries: IntegrityEntry[]
  /** Offset just after the last complete record (the truncation point). */
  validEndOffset: number
  stopReason: IlogStopReason
  stopSeq: number | null
}

interface ChainHeader {
  logId: string
  carry: string
  seq: number
}

/** Parse + validate the header line of a chain file. */
function parseHeaderLine(line: string, path: string): ChainHeader {
  let parsed: unknown
  try {
    parsed = JSON.parse(line) as unknown
  } catch {
    throw new SelfImpulseError('STORAGE_CORRUPT', `integrity log ${basename(path)} has a malformed header`)
  }
  if (
    !isRecord(parsed) ||
    parsed.t !== 'h' ||
    parsed.v !== ILOG_VERSION ||
    typeof parsed.logId !== 'string' ||
    !HEX64_RE.test(parsed.logId) ||
    typeof parsed.carry !== 'string' ||
    !HEX64_RE.test(parsed.carry) ||
    typeof parsed.seq !== 'number' ||
    !Number.isSafeInteger(parsed.seq) ||
    parsed.seq < 0
  ) {
    throw new SelfImpulseError('STORAGE_CORRUPT', `integrity log ${basename(path)} has a malformed header`)
  }
  return { logId: parsed.logId, carry: parsed.carry, seq: parsed.seq }
}

/**
 * Parse one chain file line by line. Stops at the first inconsistency with a
 * precise reason: a partial trailing record is a torn tail (crash, safely
 * truncatable); a bad hash / seq gap / unparsable complete line is suspected
 * tampering (never truncated).
 */
export function parseChainFile(path: string, bytes: Buffer): ParsedChainFile {
  const newline = bytes.indexOf(0x0a)
  if (newline < 0) {
    throw new SelfImpulseError('STORAGE_CORRUPT', `integrity log ${basename(path)} is smaller than its header`)
  }
  const header = parseHeaderLine(bytes.subarray(0, newline).toString('utf8'), path)
  const entries: IntegrityEntry[] = []
  let pos = newline + 1
  let prevHash = header.carry
  let prevSeq: number | null = header.seq > 0 ? header.seq : null
  let stopReason: IlogStopReason = 'clean-eof'
  let stopSeq: number | null = null
  while (pos < bytes.length) {
    const next = bytes.indexOf(0x0a, pos)
    if (next < 0) {
      // No trailing newline: a partial record (the writer emits the newline
      // with the record), so this is crash debris, not tampering.
      stopReason = 'torn-tail'
      break
    }
    const line = bytes.subarray(pos, next).toString('utf8')
    let record: ChainRecord
    try {
      record = parseEntryLine(line)
    } catch {
      stopReason = 'bad-entry'
      stopSeq = (prevSeq ?? 0) + 1
      break
    }
    const body = entryBody(record.seq, record.at, record.kind, record.p)
    const expected = entryChainHash(prevHash, body)
    if (!hexEqual(expected, record.h)) {
      stopReason = 'chain-mismatch'
      stopSeq = record.seq
      break
    }
    if (prevSeq !== null && record.seq !== prevSeq + 1) {
      stopReason = 'seq-discontinuity'
      stopSeq = record.seq
      break
    }
    entries.push({
      seq: record.seq,
      at: record.at,
      kind: record.kind,
      payload: new Uint8Array(Buffer.from(record.p, 'base64')),
      body,
      chainHash: record.h
    })
    prevHash = record.h
    prevSeq = record.seq
    pos = next + 1
  }
  return { path, logId: header.logId, carry: header.carry, headerSeq: header.seq, entries, validEndOffset: pos, stopReason, stopSeq }
}

// ---------------------------------------------------------------------------
// Options + result types
// ---------------------------------------------------------------------------

/** Options for opening one integrity log. */
export interface IntegrityLogOptions {
  /** Directory holding this log's files (created when missing). */
  dir: string
  /** Name prefix (several independent logs may share a directory). */
  name?: string
  /** HMAC key for anchors (required by `anchor`/`verifyAnchors`). */
  anchorKey?: Uint8Array
  /** fsync after every N appends (1 = every append, 0 = manual `flush`). */
  fsyncEvery?: number
  /** Auto-anchor after every N entries (0 = off). */
  autoAnchorEvery?: number
  /** Injectable clock for entry timestamps. */
  nowMs?: () => number
  /** Read cap of one chain file (default 256 MiB). */
  maxFileBytes?: number
}

/** The result of one append. */
export interface AppendResult {
  seq: number
  chainHash: string
}

/** The result of a chain verification. */
export interface ChainVerifyResult {
  valid: boolean
  firstBadSeq: number | null
  checked: number
  reason?: string
}

/** One anchor range. */
export interface AnchorInfo {
  fromSeq: number
  toSeq: number
  chainHashAt: string
}

/** The result of anchor verification. */
export interface AnchorVerifyResult {
  valid: boolean
  firstBadIndex: number | null
  count: number
  reason?: string
}

/** The result of a compaction. */
export interface CompactInfo {
  snapshotFile: string
  newGeneration: number
  entriesCompacted: number
  verified: boolean
}

/** What opening the log found. */
export interface OpenReport {
  generation: number
  lastSeq: number
  entryCount: number
  /** A partial record at EOF was truncated on open. */
  tornTail: boolean
  repairedBytes: number
  /** Mid-file chain mismatch: suspected tampering, file left untouched. */
  tamperSuspected: boolean
  logId: string
}

// ---------------------------------------------------------------------------
// IntegrityLog
// ---------------------------------------------------------------------------

/**
 * The tamper-evident append-only log. One instance writes one log (one
 * `name` prefix) inside one directory; appends advance a hash chain that
 * `verifyChain` re-derives from the stored bytes.
 */
export class IntegrityLog {
  readonly dir: string
  readonly name: string
  private readonly anchorKey: Uint8Array | null
  private readonly fsyncEvery: number
  private readonly autoAnchorEvery: number
  private readonly nowMs: () => number
  private readonly maxFileBytes: number

  private logId: string
  private generation: number
  private activeName: string
  private fd!: FileHandle
  private prevHash: string
  private lastSeqValue = 0
  private appendedSinceFsync = 0
  private closed = false
  private lastAnchorSeq = 0
  private openTornTail = false
  private openRepairedBytes = 0
  private openTamperSuspected = false

  private constructor(options: IntegrityLogOptions) {
    this.dir = options.dir
    this.name = options.name ?? 'audit'
    this.anchorKey = options.anchorKey ?? null
    this.fsyncEvery = options.fsyncEvery ?? 1
    this.autoAnchorEvery = options.autoAnchorEvery ?? 0
    this.nowMs = options.nowMs ?? Date.now
    this.maxFileBytes = options.maxFileBytes ?? ILOG_DEFAULT_MAX_FILE_BYTES
    this.logId = ''
    this.generation = 0
    this.activeName = ''
    this.prevHash = ''
  }

  static async open(options: IntegrityLogOptions): Promise<IntegrityLog> {
    if (!isRecord(options)) throw new SelfImpulseError('INVALID_INPUT', 'IntegrityLog.open requires an options object')
    const dir = assertNonEmptyString(options.dir, 'integrity log dir')
    const log = new IntegrityLog({ ...options, dir })
    if (!Number.isSafeInteger(log.fsyncEvery) || log.fsyncEvery < 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'fsyncEvery must be a non-negative integer')
    }
    if (log.anchorKey !== null && log.anchorKey.length < 16) {
      throw new SelfImpulseError('INVALID_INPUT', 'anchor key must be at least 16 bytes')
    }
    await ensureDir(dir)
    const opened = await log.openOrCreate()
    log.logId = opened.logId
    log.generation = opened.generation
    log.activeName = opened.activeName
    log.prevHash = opened.prevHash
    log.lastSeqValue = opened.lastSeq
    log.openTornTail = opened.tornTail
    log.openRepairedBytes = opened.repairedBytes
    log.openTamperSuspected = opened.tamperSuspected
    log.lastAnchorSeq = opened.lastAnchorSeq
    log.fd = await open(log.activePath(), 'a')
    return log
  }

  // -- naming ---------------------------------------------------------------

  private fileBase(generation: number): string {
    return `${this.name}-${generation.toString(10).padStart(6, '0')}`
  }

  private activePath(name = this.activeName): string {
    return join(this.dir, name)
  }

  private snapshotPath(generation: number): string {
    return join(this.dir, `${this.name}-snap-${generation.toString(10).padStart(6, '0')}.jsonl`)
  }

  private anchorsPath(): string {
    return join(this.dir, `${this.name}-anchors.jsonl`)
  }

  private async listGenerations(): Promise<number[]> {
    let names: string[]
    try {
      names = await readdir(this.dir)
    } catch {
      return []
    }
    const prefix = `${this.name}-`
    const generations: number[] = []
    for (const file of names) {
      if (!file.startsWith(prefix)) continue
      const match = GEN_SUFFIX_RE.exec(file.slice(prefix.length))
      if (match) generations.push(Number(match[1]))
    }
    return generations.sort((a, b) => a - b)
  }

  private async listSnapshotGenerations(): Promise<number[]> {
    let names: string[]
    try {
      names = await readdir(this.dir)
    } catch {
      return []
    }
    const prefix = `${this.name}-snap-`
    const generations: number[] = []
    for (const file of names) {
      if (!file.startsWith(prefix)) continue
      const match = GEN_SUFFIX_RE.exec(file.slice(prefix.length))
      if (match) generations.push(Number(match[1]))
    }
    return generations.sort((a, b) => a - b)
  }

  // -- open -----------------------------------------------------------------

  private async openOrCreate(): Promise<{
    logId: string
    generation: number
    activeName: string
    prevHash: string
    lastSeq: number
    tornTail: boolean
    repairedBytes: number
    tamperSuspected: boolean
    lastAnchorSeq: number
  }> {
    const generations = await this.listGenerations()
    if (generations.length > 0) {
      const generation = generations[generations.length - 1]
      const name = `${this.fileBase(generation)}.jsonl`
      const path = this.activePath(name)
      const bytes = await this.readCapped(path)
      const parsed = parseChainFile(path, bytes)
      const tornTail = parsed.stopReason === 'torn-tail'
      const tamperSuspected = parsed.stopReason === 'chain-mismatch' || parsed.stopReason === 'seq-discontinuity' || parsed.stopReason === 'bad-entry'
      let repairedBytes = 0
      if (tornTail && parsed.validEndOffset < bytes.length) {
        const handle = await open(path, 'r+')
        try {
          await handle.truncate(parsed.validEndOffset)
          await handle.sync()
        } finally {
          await handle.close()
        }
        repairedBytes = bytes.length - parsed.validEndOffset
      }
      const last = parsed.entries.length > 0 ? parsed.entries[parsed.entries.length - 1] : null
      return {
        logId: parsed.logId,
        generation,
        activeName: name,
        prevHash: last !== null ? last.chainHash : parsed.carry,
        lastSeq: last !== null ? last.seq : parsed.headerSeq,
        tornTail,
        repairedBytes,
        tamperSuspected,
        lastAnchorSeq: await this.readLastAnchorSeq(parsed.logId)
      }
    }

    const snapshotGenerations = await this.listSnapshotGenerations()
    if (snapshotGenerations.length > 0) {
      const generation = snapshotGenerations[snapshotGenerations.length - 1]
      const parsed = await this.parseSnapshot(generation)
      const last = parsed.entries.length > 0 ? parsed.entries[parsed.entries.length - 1] : null
      const prevHash = last !== null ? last.chainHash : parsed.carry
      const lastSeq = last !== null ? last.seq : parsed.headerSeq
      const newGeneration = generation + 1
      const activeName = `${this.fileBase(newGeneration)}.jsonl`
      await this.writeHeader(this.activePath(activeName), parsed.logId, prevHash, lastSeq)
      return {
        logId: parsed.logId,
        generation: newGeneration,
        activeName,
        prevHash,
        lastSeq,
        tornTail: false,
        repairedBytes: 0,
        tamperSuspected: false,
        lastAnchorSeq: await this.readLastAnchorSeq(parsed.logId)
      }
    }

    const logId = createHash('sha256')
      .update(Buffer.concat([Buffer.from('si.ilog.identity.v1\0'), Buffer.from(cryptoRandomBytes())]))
      .digest('hex')
    const prevHash = createHash('sha256').update(`si.ilog.genesis.v1\0${logId}`, 'utf8').digest('hex')
    const activeName = `${this.fileBase(1)}.jsonl`
    await this.writeHeader(this.activePath(activeName), logId, prevHash, 0)
    return { logId, generation: 1, activeName, prevHash, lastSeq: 0, tornTail: false, repairedBytes: 0, tamperSuspected: false, lastAnchorSeq: 0 }
  }

  /** Read one chain file under the configured size cap. */
  private async readCapped(path: string): Promise<Buffer> {
    let bytes: Buffer
    try {
      bytes = await readFile(path)
    } catch (e) {
      if (isNodeError(e, 'ENOENT')) throw new SelfImpulseError('NOT_FOUND', `integrity log file ${basename(path)} is missing`)
      throw storageWriteError(`cannot read integrity log ${basename(path)}`, e)
    }
    if (bytes.length > this.maxFileBytes) {
      throw new SelfImpulseError('STORAGE_CORRUPT', `integrity log file ${basename(path)} exceeds the read cap`, {
        details: { size: bytes.length, maxFileBytes: this.maxFileBytes }
      })
    }
    return bytes
  }

  /** Atomically create a header-only chain file. */
  private async writeHeader(path: string, logId: string, carry: string, seq: number): Promise<void> {
    const header = stableStringify({ t: 'h', v: ILOG_VERSION, logId, carry, seq })
    const handle = await open(path, 'w')
    try {
      await handle.write(Buffer.from(header + '\n', 'utf8'))
      await handle.sync()
    } finally {
      await handle.close()
    }
    await fsyncDir(this.dir)
  }

  private async parseSnapshot(generation: number): Promise<ParsedChainFile> {
    const path = this.snapshotPath(generation)
    return parseChainFile(path, await this.readCapped(path))
  }

  // -- append ---------------------------------------------------------------

  /** Append one entry; the chain advances. Durability follows `fsyncEvery`. */
  async append(kind: string, payload: Uint8Array): Promise<AppendResult> {
    this.assertNotClosed()
    if (typeof kind !== 'string' || kind.length === 0 || Buffer.byteLength(kind, 'utf8') > ILOG_MAX_KIND_BYTES) {
      throw new SelfImpulseError('INVALID_INPUT', `integrity log kind must be 1..${ILOG_MAX_KIND_BYTES} UTF-8 bytes`)
    }
    if (!(payload instanceof Uint8Array)) {
      throw new SelfImpulseError('INVALID_INPUT', 'integrity log payload must be a Uint8Array')
    }
    if (payload.length > ILOG_MAX_PAYLOAD_BYTES) {
      throw new SelfImpulseError('INVALID_INPUT', `integrity log payload exceeds ${ILOG_MAX_PAYLOAD_BYTES} bytes`)
    }
    const seq = this.lastSeqValue + 1
    const at = this.nowMs()
    const p = Buffer.from(payload).toString('base64')
    const body = entryBody(seq, at, kind, p)
    const chainHash = entryChainHash(this.prevHash, body)
    const line = stableStringify({ seq, at, kind, p, h: chainHash }) + '\n'
    try {
      await writeAll(this.fd, Buffer.from(line, 'utf8'))
    } catch (e) {
      throw storageWriteError(`integrity log append failed at seq ${seq}`, e)
    }
    this.prevHash = chainHash
    this.lastSeqValue = seq
    this.appendedSinceFsync += 1
    if (this.fsyncEvery > 0 && this.appendedSinceFsync >= this.fsyncEvery) {
      await this.flush()
    }
    if (this.autoAnchorEvery > 0 && seq % this.autoAnchorEvery === 0) {
      await this.anchor()
    }
    return { seq, chainHash }
  }

  /** Append a canonical-JSON payload. */
  async appendJson(kind: string, value: unknown): Promise<AppendResult> {
    return this.append(kind, Buffer.from(stableStringify(value), 'utf8'))
  }

  /** Force an fsync of the active file. */
  async flush(): Promise<void> {
    this.assertNotClosed()
    try {
      await this.fd.sync()
    } catch (e) {
      throw storageWriteError('integrity log fsync failed', e)
    }
    this.appendedSinceFsync = 0
  }

  // -- verification ---------------------------------------------------------

  /** All chain files in order: snapshots (asc) then the active file. */
  private async collectFiles(): Promise<ParsedChainFile[]> {
    const files: ParsedChainFile[] = []
    for (const generation of await this.listSnapshotGenerations()) {
      files.push(await this.parseSnapshot(generation))
    }
    const generations = await this.listGenerations()
    if (generations.length > 0) {
      const generation = generations[generations.length - 1]
      const path = this.activePath(`${this.fileBase(generation)}.jsonl`)
      files.push(parseChainFile(path, await this.readCapped(path)))
    }
    return files
  }

  /**
   * Verify the chain over `[from, to]` (default: everything up to the last
   * seq). Entries are re-hashed link by link, seq continuity is enforced
   * across file boundaries, and the first bad seq is reported with a reason.
   */
  async verifyChain(from = 1, to?: number): Promise<ChainVerifyResult> {
    this.assertNotClosed()
    const files = await this.collectFiles()
    for (const file of files) {
      if (file.stopReason === 'chain-mismatch' || file.stopReason === 'seq-discontinuity' || file.stopReason === 'bad-entry') {
        return {
          valid: false,
          firstBadSeq: file.stopSeq,
          checked: 0,
          reason: `chain file stopped at seq ${file.stopSeq}: ${file.stopReason} (${file.path})`
        }
      }
    }
    const entries: IntegrityEntry[] = []
    for (const file of files) entries.push(...file.entries)
    const lastSeqOverall = entries.length > 0 ? entries[entries.length - 1].seq : 0
    const toSeq = to ?? lastSeqOverall
    if (!Number.isSafeInteger(from) || from < 1 || !Number.isSafeInteger(toSeq) || toSeq < from) {
      throw new SelfImpulseError('INVALID_INPUT', 'invalid verify range', { details: { from, to: toSeq } })
    }
    let prevHash: string | null = null
    let expectedSeq = from
    let checked = 0
    let started = false
    for (const entry of entries) {
      if (entry.seq < from) {
        prevHash = entry.chainHash
        continue
      }
      if (entry.seq > toSeq) break
      if (!started) {
        started = true
        if (prevHash === null && from !== 1) {
          return { valid: false, firstBadSeq: from, checked: 0, reason: `range start seq ${from} has no predecessor in any chain file` }
        }
      }
      if (entry.seq !== expectedSeq) {
        return { valid: false, firstBadSeq: entry.seq, checked, reason: `seq discontinuity: expected ${expectedSeq}, found ${entry.seq}` }
      }
      const prev = prevHash ?? files[0].carry
      const computed = entryChainHash(prev, entry.body)
      if (!hexEqual(computed, entry.chainHash)) {
        return { valid: false, firstBadSeq: entry.seq, checked, reason: `chain hash mismatch at seq ${entry.seq}` }
      }
      prevHash = entry.chainHash
      expectedSeq += 1
      checked += 1
    }
    if (checked !== toSeq - from + 1) {
      return { valid: false, firstBadSeq: expectedSeq, checked, reason: `range incomplete: verified ${checked} of ${toSeq - from + 1} (first missing seq ${expectedSeq})` }
    }
    return { valid: true, firstBadSeq: null, checked }
  }

  // -- anchors --------------------------------------------------------------

  private anchorTag(key: Uint8Array, from: number, to: number, chainHashAt: string): string {
    return createHmac('sha256', key)
      .update(`si.ilog.anchor.v1\0${this.logId}\0${from}\0${to}\0${chainHashAt}`, 'utf8')
      .digest('hex')
  }

  /** HMAC-anchor everything appended since the last anchor. */
  async anchor(): Promise<AnchorInfo | null> {
    this.assertNotClosed()
    const key = this.anchorKey
    if (key === null) {
      throw new SelfImpulseError('INVALID_INPUT', 'anchor key required (IntegrityLogOptions.anchorKey)')
    }
    const from = this.lastAnchorSeq + 1
    const to = this.lastSeqValue
    if (to < from) return null
    const chainHashAt = this.prevHash
    const record = { from, to, at: chainHashAt, tag: this.anchorTag(key, from, to, chainHashAt) }
    const path = this.anchorsPath()
    let exists = true
    try {
      await readFile(path)
    } catch {
      exists = false
    }
    if (!exists) {
      await writeHeaderOnly(path, { t: 'h', v: ILOG_VERSION, logId: this.logId })
    }
    const handle = await open(path, 'a')
    try {
      await writeAll(handle, Buffer.from(stableStringify(record) + '\n', 'utf8'))
      await handle.sync()
    } catch (e) {
      throw storageWriteError('anchor append failed', e)
    } finally {
      await handle.close()
    }
    this.lastAnchorSeq = Math.max(this.lastAnchorSeq, to)
    return { fromSeq: from, toSeq: to, chainHashAt }
  }

  private async readAnchorFile(): Promise<{ logId: string; records: Array<{ from: number; to: number; at: string; tag: string }> } | null> {
    let text: string
    try {
      text = await readFile(this.anchorsPath(), 'utf8')
    } catch {
      return null
    }
    const lines = text.split('\n').filter((line) => line.length > 0)
    if (lines.length === 0) return null
    let header: unknown
    try {
      header = JSON.parse(lines[0]) as unknown
    } catch {
      return null
    }
    if (!isRecord(header) || header.t !== 'h' || header.v !== ILOG_VERSION || typeof header.logId !== 'string') return null
    const records: Array<{ from: number; to: number; at: string; tag: string }> = []
    for (const line of lines.slice(1)) {
      let parsed: unknown
      try {
        parsed = JSON.parse(line) as unknown
      } catch {
        return null
      }
      if (
        !isRecord(parsed) ||
        typeof parsed.from !== 'number' ||
        typeof parsed.to !== 'number' ||
        typeof parsed.at !== 'string' ||
        typeof parsed.tag !== 'string'
      ) {
        return null
      }
      records.push({ from: parsed.from, to: parsed.to, at: parsed.at, tag: parsed.tag })
    }
    return { logId: header.logId, records }
  }

  private async readLastAnchorSeq(expectedLogId: string): Promise<number> {
    const anchors = await this.readAnchorFile()
    if (anchors === null || anchors.logId !== expectedLogId) return 0
    return anchors.records.reduce((max, record) => Math.max(max, record.to), 0)
  }

  /**
   * Verify every anchor: MAC correctness AND that each anchor's chain hash
   * matches the stored hash of its `to` entry in the assembled chain files.
   */
  async verifyAnchors(key?: Uint8Array): Promise<AnchorVerifyResult> {
    this.assertNotClosed()
    const macKey = key ?? this.anchorKey
    if (macKey === null) {
      throw new SelfImpulseError('INVALID_INPUT', 'anchor key required (IntegrityLogOptions.anchorKey or argument)')
    }
    const anchors = await this.readAnchorFile()
    if (anchors === null) return { valid: true, firstBadIndex: null, count: 0 }
    if (anchors.logId !== this.logId) {
      return { valid: false, firstBadIndex: null, count: 0, reason: 'anchor file belongs to a different log' }
    }
    const hashBySeq = new Map<number, string>()
    for (const file of await this.collectFiles()) {
      for (const entry of file.entries) hashBySeq.set(entry.seq, entry.chainHash)
    }
    for (let index = 0; index < anchors.records.length; index++) {
      const record = anchors.records[index]
      const expected = this.anchorTag(macKey, record.from, record.to, record.at)
      if (!hexEqual(expected, record.tag)) {
        return { valid: false, firstBadIndex: index, count: index + 1, reason: `anchor ${index} MAC mismatch` }
      }
      const entryHash = hashBySeq.get(record.to)
      if (entryHash === undefined || !hexEqual(entryHash, record.at)) {
        return { valid: false, firstBadIndex: index, count: index + 1, reason: `anchor ${index} chain hash does not match entry seq ${record.to}` }
      }
    }
    return { valid: true, firstBadIndex: null, count: anchors.records.length }
  }

  // -- compaction -----------------------------------------------------------

  /**
   * Compact: the active file becomes an immutable snapshot (atomic rename),
   * a fresh generation continues the chain from the carried hash, and the
   * whole assembled chain is verified before success is reported. Snapshots
   * are the audit archive and are retained; only the active file rotates.
   * A crash between rename and creation is healed at open from the newest
   * snapshot.
   */
  async compact(): Promise<CompactInfo> {
    this.assertNotClosed()
    const entriesBefore = (await this.collectFiles()).reduce((count, file) => count + file.entries.length, 0)
    const previousGeneration = this.generation
    const snapshot = this.snapshotPath(previousGeneration)
    await this.flush()
    await this.fd.close()
    try {
      await rename(this.activePath(), snapshot)
      await fsyncDir(this.dir)
    } catch (e) {
      // Reopen the active file so the log stays usable, then surface.
      this.fd = await open(this.activePath(), 'a')
      throw storageWriteError('integrity log compaction rename failed', e)
    }
    const newGeneration = previousGeneration + 1
    const activeName = `${this.fileBase(newGeneration)}.jsonl`
    await this.writeHeader(this.activePath(activeName), this.logId, this.prevHash, this.lastSeqValue)
    this.generation = newGeneration
    this.activeName = activeName
    this.fd = await open(this.activePath(), 'a')
    const verify = await this.verifyChain(1, this.lastSeqValue)
    if (!verify.valid) {
      throw new SelfImpulseError('STORAGE_CORRUPT', 'integrity log compaction verification failed', {
        details: { dir: this.dir, firstBadSeq: verify.firstBadSeq, reason: verify.reason }
      })
    }
    return {
      snapshotFile: basename(snapshot),
      newGeneration,
      entriesCompacted: entriesBefore,
      verified: verify.valid
    }
  }

  // -- info -----------------------------------------------------------------

  /** The seq of the newest entry. */
  get lastSeq(): number {
    return this.lastSeqValue
  }

  /** The current chain root (hex). */
  get chainRoot(): string {
    return this.prevHash
  }

  /** The log identity (hex). */
  get logIdentity(): string {
    return this.logId
  }

  /** The active file name. */
  get activeFileName(): string {
    return this.activeName
  }

  /** What opening the log found. */
  async openReport(): Promise<OpenReport> {
    const active = parseChainFile(this.activePath(), await this.readCapped(this.activePath()))
    return {
      generation: this.generation,
      lastSeq: this.lastSeqValue,
      entryCount: active.entries.length,
      tornTail: this.openTornTail,
      repairedBytes: this.openRepairedBytes,
      tamperSuspected: this.openTamperSuspected,
      logId: this.logId
    }
  }

  async close(): Promise<void> {
    if (this.closed) return
    try {
      if (this.appendedSinceFsync > 0) await this.flush()
    } finally {
      await this.fd.close()
      this.closed = true
    }
  }

  private assertNotClosed(): void {
    if (this.closed) throw new SelfImpulseError('INVALID_INPUT', 'integrity log is closed', { details: { dir: this.dir } })
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Write the whole buffer through a FileHandle, tolerating short writes. */
async function writeAll(handle: FileHandle, data: Uint8Array): Promise<void> {
  let written = 0
  while (written < data.length) {
    const { bytesWritten } = await handle.write(data, written, data.length - written)
    if (bytesWritten <= 0) throw new Error('write made no progress')
    written += bytesWritten
  }
}

/** Atomically create a header-only file (used for the anchor file). */
async function writeHeaderOnly(path: string, header: Record<string, unknown>): Promise<void> {
  const handle = await open(path, 'w')
  try {
    await handle.write(Buffer.from(stableStringify(header) + '\n', 'utf8'))
    await handle.sync()
  } finally {
    await handle.close()
  }
}

/** CSPRNG bytes (node:crypto, no dependency). */
function cryptoRandomBytes(): Uint8Array {
  return randomBytes(32)
}
