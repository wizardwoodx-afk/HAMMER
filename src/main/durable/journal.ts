/**
 * SelfImpulse — the durable execution journal: a crash-proof write-ahead log.
 *
 * Every sovereign run (a `srun_…`) records its full history — inferences,
 * routing decisions, tool calls and results, graph transitions, saga steps,
 * suspensions, resumes, idempotency hits, loop-guard trips, grammar
 * verdicts and human decisions — into an append-only WAL file whose on-disk
 * framing survives arbitrary crashes:
 *
 * ```text
 * +---------------------+---------------------------+----------------------+
 * | 4-byte big-endian   | 4-byte big-endian         | payload (UTF-8 JSON  |
 * | payload length      | CRC32 of payload           | of the frame wrapper)|
 * +---------------------+---------------------------+----------------------+
 * ```
 *
 * The payload is the JSON serialization of the frame *wrapper* (the
 * `JournalFrame` contract minus its `crc32` member, plus a format version
 * stamp). The CRC32 guard is the IEEE-802.3 reflected polynomial (table
 * driven, exported as `crc32` for test vectors). `bodyDigest` is the
 * SHA-256 hex digest of the canonical JSON of the frame body, so a single
 * bit flip anywhere in a frame is detectable twice over.
 *
 * Crash recovery (`recoveryScan`) reads every frame sequentially:
 *
 * - a *torn tail* (a frame whose header or payload was only partially
 *   written before the crash) is quarantined — the damaged byte range is
 *   copied to `<journal>.partial-<stamp>` (evidence preserved) and the
 *   journal is truncated to the last good frame and fsynced;
 * - a *CRC mismatch* on an otherwise complete frame is never silently
 *   repaired — `recoveryScan` rejects the file with `STORAGE_CORRUPT`
 *   naming the exact offending frame `seq`;
 * - a chain break (non-gapless per-run sequence numbers) or a digest
 *   mismatch is rejected the same way.
 *
 * Random access is served by a sidecar seq-index (`<journal>.idx.json`)
 * mapping `(runId, seq) → byte offset` so `readRun` performs true O(1)
 * positioned reads instead of full-file scans; a missing or stale index
 * self-heals by rebuilding it from a recovery scan.
 *
 * Public surface: `crc32`, `computeBodyDigest`, `encodeFrame`,
 * `encodeFrames`, `decodeFrames`, `verifyChain`, `recoveryScan`, `readRun`,
 * `readAllFrames`, `appendJournal`, `journalFileFor`, `journalIndexPath`,
 * `JournalWriter`, `JournalEntry`, `RecoveryReport`, `JournalIndexFile`.
 */
import { createHash, randomBytes } from 'node:crypto'
import { open, readFile, stat } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { SelfImpulseError } from '@shared/sovereign'
import { canonicalJson, isId, stableStringify } from '../sovereign-support/contracts'
import type { CoworkerId, JournalFrame, JournalKind, RunId } from '@shared/sovereign'
import {
  SI_FILE_VERSION,
  assertJsonSafe,
  assertNonEmptyString,
  atomicWriteFile,
  ensureDir,
  isRecord,
  nowIso,
  storageWriteError
} from '../sovereign-support/fs-utils'
import type { GroupCommitStats } from './groupcommit'
import { GroupCommitLog } from './groupcommit'

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Length of the fixed frame header: 4-byte length + 4-byte CRC32. */
export const FRAME_HEADER_BYTES = 8

/**
 * Hard ceiling on a single frame payload. A length prefix beyond this is
 * treated as corruption rather than a torn tail, so a garbage header can
 * never make the recovery scan allocate unbounded memory.
 */
export const MAX_FRAME_BYTES = 64 * 1024 * 1024

/** On-disk wrapper format version (inside the payload JSON as `v`). */
const WRAPPER_VERSION = 1

/** Every record kind the journal accepts, from the sovereign contracts. */
const JOURNAL_KINDS: readonly JournalKind[] = [
  'inference',
  'routing',
  'tool_call',
  'tool_result',
  'graph_transition',
  'saga_step',
  'suspension',
  'resume',
  'idempotency_hit',
  'loop_guard',
  'grammar_verdict',
  'human_decision'
]

// ---------------------------------------------------------------------------
// CRC32 — IEEE 802.3 reflected polynomial, table driven
// ---------------------------------------------------------------------------

/** The 256-entry CRC32 lookup table for polynomial 0xEDB88320. */
const CRC32_TABLE: readonly number[] = buildCrc32Table()

/** Build the CRC32 lookup table (performed once at module load). */
function buildCrc32Table(): number[] {
  const table = new Array<number>(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  return table
}

/**
 * CRC32 (IEEE 802.3, reflected, init/xor 0xFFFFFFFF) over `bytes` as an
 * unsigned 32-bit integer. Standard check value: `crc32('123456789') ===
 * 0xCBF43926`.
 */
export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

// ---------------------------------------------------------------------------
// Digests
// ---------------------------------------------------------------------------

/**
 * SHA-256 hex digest of the canonical JSON of a frame body. The body is
 * JSON-safety checked first (finite numbers, plain objects, no cycles) and
 * canonicalized (sorted keys, no insignificant whitespace) so the digest is
 * a deterministic function of the value, not of its serialization history.
 */
export function computeBodyDigest(body: unknown): string {
  assertJsonSafe(body, 'frame body')
  return createHash('sha256').update(canonicalJson(body), 'utf8').digest('hex')
}

/** True when `hex` is exactly 64 lowercase hexadecimal characters. */
function isHex64(hex: unknown): hex is string {
  if (typeof hex !== 'string' || hex.length !== 64) return false
  for (let i = 0; i < 64; i++) {
    const c = hex.charCodeAt(i)
    const isDigit = c >= 0x30 && c <= 0x39
    const isLowerAf = c >= 0x61 && c <= 0x66
    if (!isDigit && !isLowerAf) return false
  }
  return true
}

// ---------------------------------------------------------------------------
// Frame wrapper (the payload JSON) and entry (the append input)
// ---------------------------------------------------------------------------

/**
 * The frame payload as serialized on disk: the `JournalFrame` contract
 * minus `crc32`, plus the wrapper format version.
 */
interface FrameWrapper {
  v: number
  seq: number
  runId: string
  coworkerId: string | null
  kind: JournalKind
  at: string
  bodyDigest: string
  body: unknown
}

/**
 * One journal append request. The caller supplies the semantic content; the
 * journal assigns `seq`, `at`, `bodyDigest` and `crc32` at append time.
 */
export interface JournalEntry {
  /** The sovereign run the frame belongs to (`srun_…`). */
  runId: RunId
  /** The coworker that authored the frame, or `null` for system frames. */
  coworkerId: CoworkerId | null
  kind: JournalKind
  /** JSON-safe frame body (kind-specific payload). */
  body: unknown
}

/** Validate a caller-supplied journal entry; returns it unchanged. */
function assertJournalEntry(entry: JournalEntry): JournalEntry {
  if (!isRecord(entry)) {
    throw new SelfImpulseError('INVALID_INPUT', 'journal entry must be a plain object')
  }
  if (!isId(entry.runId, 'srun')) {
    throw new SelfImpulseError('INVALID_INPUT', 'journal entry runId must be an srun_ identifier')
  }
  if (entry.coworkerId !== null && !isId(entry.coworkerId, 'cwk')) {
    throw new SelfImpulseError('INVALID_INPUT', 'journal entry coworkerId must be a cwk_ identifier or null')
  }
  if (!JOURNAL_KINDS.includes(entry.kind as JournalKind)) {
    throw new SelfImpulseError('INVALID_INPUT', `journal entry kind "${String(entry.kind)}" is not a journal kind`)
  }
  assertJsonSafe(entry.body, 'journal entry body')
  return entry
}

// ---------------------------------------------------------------------------
// Encode
// ---------------------------------------------------------------------------

/**
 * Encode one complete `JournalFrame` into its on-disk representation:
 * `[4-byte BE length][4-byte BE CRC32][payload]`. The CRC stored in both
 * the header and `frame.crc32` must agree with the freshly computed CRC of
 * the serialized wrapper — an inconsistent frame is rejected rather than
 * written, so a mangled frame can never reach the disk.
 */
export function encodeFrame(frame: JournalFrame): Buffer {
  const payload = Buffer.from(stableStringify(wrapperFor(frame)), 'utf8')
  const computed = crc32(payload)
  if (computed !== frame.crc32) {
    throw new SelfImpulseError('INVALID_INPUT', 'encodeFrame: frame crc32 does not match its payload', {
      details: { seq: frame.seq, expected: computed, recorded: frame.crc32 }
    })
  }
  return encodeBuffer(payload, computed)
}

/** Encode many frames into one contiguous buffer. */
export function encodeFrames(frames: readonly JournalFrame[]): Buffer {
  const parts: Buffer[] = []
  for (const frame of frames) parts.push(encodeFrame(frame))
  return Buffer.concat(parts)
}

/** Assemble the header + payload bytes for a payload buffer and its CRC. */
function encodeBuffer(payload: Buffer, computed: number): Buffer {
  const out = Buffer.allocUnsafe(FRAME_HEADER_BYTES + payload.length)
  out.writeUInt32BE(payload.length, 0)
  out.writeUInt32BE(computed, 4)
  payload.copy(out, FRAME_HEADER_BYTES)
  return out
}

/**
 * Encode one raw payload into the durable frame format
 * `[4-byte BE length][4-byte BE CRC32][payload]`, computing the CRC here.
 * The store layer reuses this exact framing so every durable file in the
 * subsystem shares one crash-detection discipline.
 */
export function encodeRawFrame(payload: Uint8Array): Buffer {
  if (!(payload instanceof Uint8Array) || payload.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'encodeRawFrame requires a non-empty Uint8Array')
  }
  if (payload.length > MAX_FRAME_BYTES) {
    throw new SelfImpulseError('INVALID_INPUT', `encodeRawFrame payload exceeds ${MAX_FRAME_BYTES} bytes`, {
      details: { bytes: payload.length }
    })
  }
  const buf = Buffer.from(payload)
  return encodeBuffer(buf, crc32(buf))
}

/**
 * Materialize a frame for `entry` at sequence number `seq`: computes the
 * wrapper, serializes it, computes the CRC and returns both the contract
 * frame and its encoded bytes. Pure except for the passed timestamp.
 */
function materializeFrame(entry: JournalEntry, seq: number, at: string): { frame: JournalFrame; buffer: Buffer } {
  const wrapper: FrameWrapper = {
    v: WRAPPER_VERSION,
    seq,
    runId: entry.runId,
    coworkerId: entry.coworkerId,
    kind: entry.kind,
    at,
    bodyDigest: computeBodyDigest(entry.body),
    body: entry.body
  }
  const payload = Buffer.from(stableStringify(wrapper), 'utf8')
  const computed = crc32(payload)
  return {
    frame: {
      seq,
      runId: wrapper.runId,
      coworkerId: wrapper.coworkerId,
      kind: wrapper.kind,
      at,
      bodyDigest: wrapper.bodyDigest,
      body: wrapper.body,
      crc32: computed
    },
    buffer: encodeBuffer(payload, computed)
  }
}

/** Reconstruct the on-disk wrapper of a frame (used by encode paths). */
function wrapperFor(frame: JournalFrame): FrameWrapper {
  return {
    v: WRAPPER_VERSION,
    seq: frame.seq,
    runId: frame.runId,
    coworkerId: frame.coworkerId,
    kind: frame.kind,
    at: frame.at,
    bodyDigest: frame.bodyDigest,
    body: frame.body
  }
}

// ---------------------------------------------------------------------------
// Decode
// ---------------------------------------------------------------------------

/** The outcome of attempting to decode one frame at a byte offset. */
type DecodeOutcome =
  | { ok: true; frame: JournalFrame; next: number }
  | { ok: false; kind: 'torn'; from: number }
  | { ok: false; kind: 'corrupt'; error: SelfImpulseError }

/** Read a big-endian uint32 from `bytes` at `offset`. */
function readUInt32BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0
}

/**
 * Decode one frame at `offset`. Three possible results:
 *
 * - `ok` — a fully verified frame and the offset just past it;
 * - `torn` — the file ends inside this frame (partial header or partial
 *   payload): a crash artifact, recoverable by truncation;
 * - `corrupt` — the bytes are complete but wrong (CRC mismatch, unparsable
 *   payload, contract violation, digest mismatch): the caller must reject.
 *
 * The CRC-mismatch error carries the offending frame's `seq` (extracted
 * from the payload when it still parses) so callers can point at the exact
 * frame that failed verification.
 */
function decodeFrameAt(bytes: Uint8Array, offset: number): DecodeOutcome {
  const total = bytes.length
  if (offset < 0 || offset >= total) {
    return { ok: false, kind: 'torn', from: Math.min(Math.max(offset, 0), total) }
  }
  const remaining = total - offset
  if (remaining < FRAME_HEADER_BYTES) {
    return { ok: false, kind: 'torn', from: offset }
  }
  const payloadLength = readUInt32BE(bytes, offset)
  const recordedCrc = readUInt32BE(bytes, offset + 4)
  if (payloadLength === 0) {
    return {
      ok: false,
      kind: 'corrupt',
      error: new SelfImpulseError('STORAGE_CORRUPT', `frame at byte offset ${offset} declares a zero-length payload`)
    }
  }
  if (payloadLength > MAX_FRAME_BYTES) {
    return {
      ok: false,
      kind: 'corrupt',
      error: new SelfImpulseError(
        'STORAGE_CORRUPT',
        `frame at byte offset ${offset} declares ${payloadLength} payload bytes, above the ${MAX_FRAME_BYTES} limit`
      )
    }
  }
  const payloadEnd = offset + FRAME_HEADER_BYTES + payloadLength
  if (payloadEnd > total) {
    return { ok: false, kind: 'torn', from: offset }
  }
  const payloadView = Buffer.from(bytes.buffer, bytes.byteOffset + offset + FRAME_HEADER_BYTES, payloadLength)
  const payloadText = payloadView.toString('utf8')
  let parsed: unknown = null
  let parsedOk = false
  try {
    parsed = JSON.parse(payloadText) as unknown
    parsedOk = true
  } catch {
    parsedOk = false
  }
  const actualCrc = crc32(payloadView)
  if (actualCrc !== recordedCrc) {
    const seq = parsedOk && isRecord(parsed) && typeof parsed.seq === 'number' ? parsed.seq : null
    return {
      ok: false,
      kind: 'corrupt',
      error: new SelfImpulseError('STORAGE_CORRUPT', `CRC32 mismatch for frame seq ${seq ?? '?'} at byte offset ${offset}`, {
        details: { seq: seq ?? undefined, offset, recorded: recordedCrc, actual: actualCrc }
      })
    }
  }
  if (!parsedOk || !isRecord(parsed)) {
    return {
      ok: false,
      kind: 'corrupt',
      error: new SelfImpulseError('STORAGE_CORRUPT', `frame at byte offset ${offset} has an unparsable payload despite a valid CRC`)
    }
  }
  const wrapper = parsed
  if (wrapper.v !== WRAPPER_VERSION) {
    return {
      ok: false,
      kind: 'corrupt',
      error: new SelfImpulseError('STORAGE_CORRUPT', `frame at byte offset ${offset} has unknown wrapper version ${String(wrapper.v)}`)
    }
  }
  if (typeof wrapper.seq !== 'number' || !Number.isInteger(wrapper.seq) || wrapper.seq <= 0) {
    return {
      ok: false,
      kind: 'corrupt',
      error: new SelfImpulseError('STORAGE_CORRUPT', `frame at byte offset ${offset} has an invalid seq`)
    }
  }
  if (!isId(wrapper.runId, 'srun')) {
    return {
      ok: false,
      kind: 'corrupt',
      error: new SelfImpulseError('STORAGE_CORRUPT', `frame seq ${wrapper.seq} has an invalid runId`)
    }
  }
  if (wrapper.coworkerId !== null && !isId(wrapper.coworkerId, 'cwk')) {
    return {
      ok: false,
      kind: 'corrupt',
      error: new SelfImpulseError('STORAGE_CORRUPT', `frame seq ${wrapper.seq} has an invalid coworkerId`)
    }
  }
  if (!JOURNAL_KINDS.includes(wrapper.kind as JournalKind)) {
    return {
      ok: false,
      kind: 'corrupt',
      error: new SelfImpulseError('STORAGE_CORRUPT', `frame seq ${wrapper.seq} has unknown kind "${String(wrapper.kind)}"`)
    }
  }
  if (typeof wrapper.at !== 'string' || wrapper.at.length === 0) {
    return {
      ok: false,
      kind: 'corrupt',
      error: new SelfImpulseError('STORAGE_CORRUPT', `frame seq ${wrapper.seq} has an invalid timestamp`)
    }
  }
  if (!isHex64(wrapper.bodyDigest)) {
    return {
      ok: false,
      kind: 'corrupt',
      error: new SelfImpulseError('STORAGE_CORRUPT', `frame seq ${wrapper.seq} has an invalid bodyDigest`)
    }
  }
  if (!('body' in wrapper)) {
    return {
      ok: false,
      kind: 'corrupt',
      error: new SelfImpulseError('STORAGE_CORRUPT', `frame seq ${wrapper.seq} is missing its body`)
    }
  }
  const digest = computeBodyDigest(wrapper.body)
  if (digest !== wrapper.bodyDigest) {
    return {
      ok: false,
      kind: 'corrupt',
      error: new SelfImpulseError(
        'STORAGE_CORRUPT',
        `frame seq ${wrapper.seq} bodyDigest mismatch (recorded ${wrapper.bodyDigest}, computed ${digest})`
      )
    }
  }
  return {
    ok: true,
    frame: {
      seq: wrapper.seq,
      runId: wrapper.runId as string,
      coworkerId: (wrapper.coworkerId as string | null) ?? null,
      kind: wrapper.kind as JournalKind,
      at: wrapper.at,
      bodyDigest: wrapper.bodyDigest,
      body: wrapper.body,
      crc32: actualCrc
    },
    next: payloadEnd
  }
}

/**
 * Decode every frame in a buffer. Unlike `recoveryScan` this is strict: a
 * torn tail, a CRC mismatch, or any contract violation throws
 * `STORAGE_CORRUPT`. Use it on buffers known to be complete; use
 * `recoveryScan` for crash recovery.
 */
export function decodeFrames(bytes: Uint8Array): JournalFrame[] {
  if (!(bytes instanceof Uint8Array)) {
    throw new SelfImpulseError('INVALID_INPUT', 'decodeFrames expects a Uint8Array')
  }
  const frames: JournalFrame[] = []
  let offset = 0
  while (offset < bytes.length) {
    const outcome = decodeFrameAt(bytes, offset)
    if (outcome.ok) {
      frames.push(outcome.frame)
      offset = outcome.next
      continue
    }
    if (outcome.kind === 'torn') {
      throw new SelfImpulseError(
        'STORAGE_CORRUPT',
        `decodeFrames: torn frame at byte offset ${outcome.from} (${bytes.length - outcome.from} trailing bytes)`
      )
    }
    throw outcome.error
  }
  return frames
}

// ---------------------------------------------------------------------------
// Chain verification
// ---------------------------------------------------------------------------

/**
 * Verify the per-run sequence chain: for every run present, frames must
 * appear in order with gapless `seq` starting at 1 (a journal file may
 * interleave multiple runs; each run's chain is checked independently).
 * Violations throw `STORAGE_CORRUPT` naming the run, the offending seq and
 * the seq that was expected.
 */
export function verifyChain(frames: readonly JournalFrame[]): void {
  const lastByRun = new Map<string, number>()
  for (const frame of frames) {
    const last = lastByRun.get(frame.runId)
    const expected = last === undefined ? 1 : last + 1
    if (frame.seq !== expected) {
      throw new SelfImpulseError(
        'STORAGE_CORRUPT',
        `journal chain broken for run ${frame.runId}: seq ${frame.seq} where ${expected} was expected`,
        { details: { runId: frame.runId, seq: frame.seq, expected } }
      )
    }
    lastByRun.set(frame.runId, frame.seq)
  }
}

// ---------------------------------------------------------------------------
// Seq-index (sidecar file for O(1) seeks)
// ---------------------------------------------------------------------------

/** The per-run slice of the seq-index: seq (as string key) → byte offset. */
export interface JournalIndexRun {
  count: number
  offsets: Record<string, number>
}

/** The sidecar seq-index file `<journal>.idx.json`. */
export interface JournalIndexFile {
  siVersion: number
  journalPath: string
  fileSize: number
  frameCount: number
  runs: Record<string, JournalIndexRun>
}

/** Path of the seq-index belonging to `journalPath`. */
export function journalIndexPath(journalPath: string): string {
  return `${journalPath}.idx.json`
}

/** Journal WAL path for `runId` inside `dir`. */
export function journalFileFor(dir: string, runId: RunId): string {
  return join(dir, `${runId}.wal`)
}

/** Validate the shape of a parsed seq-index; throws STORAGE_CORRUPT if wrong. */
function assertIndexShape(index: unknown, path: string): asserts index is JournalIndexFile {
  if (
    !isRecord(index) ||
    index.siVersion !== SI_FILE_VERSION ||
    typeof index.journalPath !== 'string' ||
    typeof index.fileSize !== 'number' ||
    !Number.isInteger(index.fileSize) ||
    index.fileSize < 0 ||
    typeof index.frameCount !== 'number' ||
    !Number.isInteger(index.frameCount) ||
    index.frameCount < 0 ||
    !isRecord(index.runs)
  ) {
    throw new SelfImpulseError('STORAGE_CORRUPT', `seq-index for ${basename(path)} is malformed`)
  }
  for (const [runId, run] of Object.entries(index.runs)) {
    if (!isId(runId, 'srun') || !isRecord(run) || typeof run.count !== 'number' || !isRecord(run.offsets)) {
      throw new SelfImpulseError('STORAGE_CORRUPT', `seq-index for ${basename(path)} has a malformed entry for run ${runId}`)
    }
    for (const [seq, off] of Object.entries(run.offsets)) {
      if (!/^\d+$/.test(seq) || typeof off !== 'number' || !Number.isInteger(off) || off < 0) {
        throw new SelfImpulseError('STORAGE_CORRUPT', `seq-index for ${basename(path)} has a malformed offset for run ${runId} seq ${seq}`)
      }
    }
  }
}

/** Build an in-memory index from decoded (frame, byte-offset) pairs. */
function buildIndex(pairs: ReadonlyArray<{ frame: JournalFrame; offset: number }>, journalPath: string, fileSize: number): JournalIndexFile {
  const runs: Record<string, JournalIndexRun> = {}
  for (const { frame, offset } of pairs) {
    let entry = runs[frame.runId]
    if (entry === undefined) {
      entry = { count: 0, offsets: {} }
      runs[frame.runId] = entry
    }
    entry.offsets[String(frame.seq)] = offset
    entry.count += 1
  }
  return { siVersion: SI_FILE_VERSION, journalPath, fileSize, frameCount: pairs.length, runs }
}

/**
 * Persist the seq-index atomically next to the journal. The index is a
 * rebuildable cache: failures here never fail a durable frame append (the
 * next reader rebuilds it); callers treat this as best-effort.
 */
async function persistIndex(index: JournalIndexFile): Promise<void> {
  await atomicWriteFile(journalIndexPath(index.journalPath), stableStringify(index, 2))
}

// ---------------------------------------------------------------------------
// Recovery scan
// ---------------------------------------------------------------------------

/** What `recoveryScan` found and did. */
export interface RecoveryReport {
  path: string
  fileBytes: number
  frames: JournalFrame[]
  runCount: number
  /** Set when a torn tail was quarantined; the frames end at `fromOffset`. */
  tornTail: { quarantinedTo: string; fromOffset: number; byteCount: number } | null
  /** The rebuilt seq-index (also persisted best-effort next to the file). */
  index: JournalIndexFile
  /** Whether the rebuilt seq-index was persisted to disk. */
  indexPersisted: boolean
}

/**
 * Copy the damaged byte range `[fromOffset, EOF)` of `path` into
 * `<path>.partial-<stamp>` (evidence preserved), then truncate the journal
 * to `fromOffset` and fsync it so the good prefix survives and subsequent
 * appends overwrite the damaged region. The stamp mixes wall-clock time
 * with cryptographic randomness so repeated incidents never collide.
 */
async function quarantineTornTail(path: string, fromOffset: number, bytes: Buffer): Promise<string> {
  const stamp = `${Date.now()}-${randomBytes(4).toString('hex')}`
  const quarantinePath = `${path}.partial-${stamp}`
  await atomicWriteFile(quarantinePath, bytes.subarray(fromOffset))
  let handle: FileHandle | null = null
  try {
    handle = await open(path, 'r+')
    await handle.truncate(fromOffset)
    await handle.sync()
    await handle.close()
    handle = null
  } catch (e) {
    if (handle !== null) await handle.close().catch(() => undefined)
    throw storageWriteError(`cannot truncate torn tail of ${basename(path)} at offset ${fromOffset}`, e)
  }
  return quarantinePath
}

/**
 * Scan a journal file and recover its frames.
 *
 * - Missing file → an empty report (nothing has been written yet).
 * - Every frame is verified: framing, CRC32, wrapper contract and body
 *   digest. A torn tail is quarantined (see `quarantineTornTail`) and the
 *   good prefix is returned. A CRC mismatch rejects the whole scan with
 *   `STORAGE_CORRUPT` naming the exact frame seq. A chain break rejects
 *   the same way.
 * - The rebuilt seq-index is persisted best-effort (a failure only means
 *   the next reader rebuilds it again; `indexPersisted` reports the result).
 */
export async function recoveryScan(path: string): Promise<RecoveryReport> {
  const journalPath = assertNonEmptyString(path, 'journal path')
  let bytes: Buffer
  try {
    bytes = await readFile(journalPath)
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'ENOENT') {
      return {
        path: journalPath,
        fileBytes: 0,
        frames: [],
        runCount: 0,
        tornTail: null,
        index: buildIndex([], journalPath, 0),
        indexPersisted: false
      }
    }
    throw storageWriteError(`cannot read journal ${basename(journalPath)}`, e)
  }
  const pairs: Array<{ frame: JournalFrame; offset: number }> = []
  let offset = 0
  let tornTail: RecoveryReport['tornTail'] = null
  while (offset < bytes.length) {
    const outcome = decodeFrameAt(bytes, offset)
    if (outcome.ok) {
      pairs.push({ frame: outcome.frame, offset })
      offset = outcome.next
      continue
    }
    if (outcome.kind === 'torn') {
      const quarantinedTo = await quarantineTornTail(journalPath, outcome.from, bytes)
      tornTail = { quarantinedTo, fromOffset: outcome.from, byteCount: bytes.length - outcome.from }
      break
    }
    throw outcome.error
  }
  const frames = pairs.map((p) => p.frame)
  verifyChain(frames)
  const goodBytes = tornTail === null ? bytes.length : tornTail.fromOffset
  const index = buildIndex(pairs, journalPath, goodBytes)
  let indexPersisted = false
  try {
    await persistIndex(index)
    indexPersisted = true
  } catch {
    indexPersisted = false
  }
  return {
    path: journalPath,
    fileBytes: goodBytes,
    frames,
    runCount: Object.keys(index.runs).length,
    tornTail,
    index,
    indexPersisted
  }
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/**
 * Load the seq-index for `path` when it exists, parses cleanly, matches
 * `path` and describes exactly `fileSize` bytes; otherwise `null` (stale or
 * absent → caller rebuilds).
 */
async function loadFreshIndex(path: string, fileSize: number): Promise<JournalIndexFile | null> {
  let text: string
  try {
    text = await readFile(journalIndexPath(path), 'utf8')
  } catch {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text) as unknown
  } catch {
    return null
  }
  try {
    assertIndexShape(parsed, path)
  } catch {
    return null
  }
  if (parsed.journalPath !== path || parsed.fileSize !== fileSize) {
    return null
  }
  return parsed
}

/**
 * Read every frame of one run from its journal file in O(1) seeks per
 * frame: the sidecar seq-index resolves `(runId, seq)` to a byte offset and
 * each frame is then fetched with positioned reads and re-verified (CRC +
 * body digest). A missing, stale or corrupt index self-heals via a full
 * recovery scan. A missing journal returns `[]`; an unknown run returns
 * `[]`.
 *
 * Bit rot after the index was built still rejects with `STORAGE_CORRUPT`
 * (the positioned read re-verifies every frame it serves).
 */
export async function readRun(path: string, runId: string): Promise<JournalFrame[]> {
  const journalPath = assertNonEmptyString(path, 'journal path')
  if (!isId(runId, 'srun')) {
    throw new SelfImpulseError('INVALID_INPUT', 'readRun: runId must be an srun_ identifier')
  }
  let size: number
  try {
    size = (await stat(journalPath)).size
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return []
    throw storageWriteError(`cannot stat journal ${basename(journalPath)}`, e)
  }
  let index = await loadFreshIndex(journalPath, size)
  if (index === null) {
    const report = await recoveryScan(journalPath)
    // The scan may have quarantined a torn tail and truncated the file;
    // its in-memory index already describes the post-recovery file.
    index = report.index
  }
  const runEntry = index.runs[runId]
  if (runEntry === undefined) return []
  const handle = await open(journalPath, 'r')
  try {
    const frames: JournalFrame[] = []
    const header = Buffer.allocUnsafe(FRAME_HEADER_BYTES)
    for (let seq = 1; seq <= runEntry.count; seq++) {
      const offset = runEntry.offsets[String(seq)]
      if (offset === undefined) {
        throw new SelfImpulseError('STORAGE_CORRUPT', `seq-index for ${basename(journalPath)} is missing offset for run ${runId} seq ${seq}`)
      }
      const { bytesRead } = await handle.read(header, 0, FRAME_HEADER_BYTES, offset)
      if (bytesRead !== FRAME_HEADER_BYTES) {
        throw new SelfImpulseError('STORAGE_CORRUPT', `journal ${basename(journalPath)} truncated at offset ${offset} while reading frame seq ${seq}`)
      }
      const payloadLength = header.readUInt32BE(0)
      const recordedCrc = header.readUInt32BE(4)
      if (payloadLength === 0 || payloadLength > MAX_FRAME_BYTES) {
        throw new SelfImpulseError('STORAGE_CORRUPT', `journal ${basename(journalPath)} has an invalid frame length ${payloadLength} at offset ${offset}`)
      }
      const combined = Buffer.allocUnsafe(FRAME_HEADER_BYTES + payloadLength)
      header.copy(combined, 0)
      // Read the payload AFTER the header already inside `combined` — the
      // second argument is the buffer offset, not the file offset.
      const payloadRead = await handle.read(combined, FRAME_HEADER_BYTES, payloadLength, offset + FRAME_HEADER_BYTES)
      if (payloadRead.bytesRead !== payloadLength) {
        throw new SelfImpulseError('STORAGE_CORRUPT', `journal ${basename(journalPath)} truncated inside payload of frame seq ${seq}`)
      }
      const decoded = decodeFrames(combined)
      if (decoded.length !== 1) {
        throw new SelfImpulseError('STORAGE_CORRUPT', `journal ${basename(journalPath)} frame at offset ${offset} did not decode as exactly one frame`)
      }
      const frame = decoded[0]
      if (frame.seq !== seq || frame.runId !== runId) {
        throw new SelfImpulseError(
          'STORAGE_CORRUPT',
          `journal ${basename(journalPath)} frame at offset ${offset} is seq ${frame.seq} of run ${frame.runId}, expected seq ${seq} of run ${runId}`
        )
      }
      if (frame.crc32 !== recordedCrc) {
        throw new SelfImpulseError('STORAGE_CORRUPT', `journal ${basename(journalPath)} frame seq ${seq} CRC mismatch`)
      }
      frames.push(frame)
    }
    return frames
  } finally {
    await handle.close().catch(() => undefined)
  }
}

/** Read and verify every frame in a journal file (full scan). */
export async function readAllFrames(path: string): Promise<JournalFrame[]> {
  const report = await recoveryScan(path)
  return report.frames
}

// ---------------------------------------------------------------------------
// Writer
// ---------------------------------------------------------------------------

/**
 * The single-writer handle for one journal file. Opens by running a full
 * recovery scan (so appends always continue past the last verified frame),
 * keeps the tail offset and per-run next sequence numbers in memory, and
 * serializes concurrent `append` calls through an internal promise chain.
 *
 * Crash discipline: frames are written at the verified tail offset, the
 * file is fsynced (`handle.sync()`), and only then is the rebuildable
 * seq-index persisted best-effort. A crash mid-batch leaves a torn tail
 * that the next `recoveryScan` quarantines.
 *
 * One writer per file per process; like `AtomicJsonFile`, cross-process
 * coordination is out of scope.
 */
export class JournalWriter {
  private readonly path: string
  private handle: FileHandle | null
  private log: GroupCommitLog | null
  private endOffset: number
  private readonly nextSeq: Map<string, number>
  private index: JournalIndexFile
  private indexChain: Promise<unknown>
  private closed: boolean

  private constructor(
    path: string,
    handle: FileHandle,
    endOffset: number,
    nextSeq: Map<string, number>,
    index: JournalIndexFile
  ) {
    this.path = path
    this.handle = handle
    this.log = new GroupCommitLog(handle, endOffset)
    this.endOffset = endOffset
    this.nextSeq = nextSeq
    this.index = index
    this.indexChain = Promise.resolve()
    this.closed = false
  }

  /**
   * Open (or create) a journal file for appending. The file is fully
   * recovered first: a torn tail is quarantined, the chain is verified, and
   * appends continue after the last good frame.
   */
  static async open(path: string): Promise<JournalWriter> {
    const journalPath = assertNonEmptyString(path, 'journal path')
    const report = await recoveryScan(journalPath)
    const nextSeq = new Map<string, number>()
    for (const frame of report.frames) {
      nextSeq.set(frame.runId, Math.max(nextSeq.get(frame.runId) ?? 0, frame.seq))
    }
    await ensureDir(dirname(journalPath))
    let handle: FileHandle
    try {
      handle = await open(journalPath, 'r+')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw storageWriteError(`cannot open journal ${basename(journalPath)}`, e)
      }
      try {
        handle = await open(journalPath, 'wx')
      } catch (e2) {
        throw storageWriteError(`cannot create journal ${basename(journalPath)}`, e2)
      }
    }
    return new JournalWriter(journalPath, handle, report.fileBytes, nextSeq, report.index)
  }

  /** Append one entry; see `append` for semantics. */
  async appendOne(entry: JournalEntry): Promise<JournalFrame> {
    const [frame] = await this.append([entry])
    return frame
  }

  /**
   * Append a batch of entries atomically from the caller's perspective:
   * sequence numbers are assigned per run (gapless, continuing the verified
   * chain), the whole batch is written at the tail offset, the batch is
   * fsynced, and the seq-index is refreshed best-effort. Returns the
   * materialized frames in append order. An empty batch returns `[]`
   * without touching disk.
   *
   * Concurrent calls coalesce through the group-commit log: sequence numbers
   * and byte offsets are assigned synchronously in call order, while the
   * fsync is shared, so N concurrent appends cost one write + one fsync
   * instead of N of each. Every returned promise still means "these bytes
   * are durable".
   */
  async append(entries: readonly JournalEntry[]): Promise<JournalFrame[]> {
    if (!Array.isArray(entries)) {
      throw new SelfImpulseError('INVALID_INPUT', 'append expects an array of journal entries')
    }
    const validated = entries.map(assertJournalEntry)
    if (this.closed || this.log === null) {
      return Promise.reject(new SelfImpulseError('INVALID_INPUT', `journal writer for ${basename(this.path)} is closed`))
    }
    if (validated.length === 0) return []
    const at = nowIso()
    const materialized: Array<{ frame: JournalFrame; buffer: Buffer }> = []
    for (const entry of validated) {
      const seq = (this.nextSeq.get(entry.runId) ?? 0) + 1
      const { frame, buffer } = materializeFrame(entry, seq, at)
      this.nextSeq.set(entry.runId, seq)
      materialized.push({ frame, buffer })
    }
    const batch = Buffer.concat(materialized.map((m) => m.buffer))
    const durable = this.log.append(batch)
    // The log assigns offsets synchronously, so the in-memory index can be
    // advanced before the write lands: frames inside one batch are
    // contiguous and the cursor advances frame by frame.
    let cursor = this.endOffset
    for (const m of materialized) {
      let runIndex = this.index.runs[m.frame.runId]
      if (runIndex === undefined) {
        runIndex = { count: 0, offsets: {} }
        this.index.runs[m.frame.runId] = runIndex
      }
      runIndex.offsets[String(m.frame.seq)] = cursor
      runIndex.count += 1
      cursor += m.buffer.length
    }
    this.endOffset = cursor
    this.index.fileSize = this.endOffset
    this.index.frameCount += materialized.length
    const frames = materialized.map((m) => m.frame)
    return durable.then(
      () => this.persistIndexSoon(),
      (error: unknown) => {
        throw error
      }
    ).then(() => frames)
  }

  /**
   * Persist the in-memory seq-index best-effort, serialized behind earlier
   * persist calls. The text is captured when called, so writes land in
   * call order and the newest index wins. A failure never fails an append:
   * the index is a rebuildable cache and the next read rebuilds it.
   */
  private persistIndexSoon(): Promise<void> {
    const text = stableStringify(this.index, 2)
    const write = async (): Promise<void> => {
      try {
        await atomicWriteFile(journalIndexPath(this.path), text)
      } catch {
        // rebuildable cache only
      }
    }
    const run = this.indexChain.then(write, write)
    this.indexChain = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  /** Group-commit syscall counters (null after close). */
  appendStats(): GroupCommitStats | null {
    return this.log === null ? null : this.log.stats()
  }

  /** The verified byte size of the journal so far. */
  get byteLength(): number {
    return this.endOffset
  }

  /** Number of frames the writer has verified or appended. */
  get frameCount(): number {
    return this.index.frameCount
  }

  /** Drain pending writes, then close the file handle. Later appends reject. */
  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    const handle = this.handle
    this.handle = null
    const log = this.log
    this.log = null
    if (log !== null) await log.close().catch(() => undefined)
    await this.indexChain.then(
      () => undefined,
      () => undefined
    )
    if (handle !== null) await handle.close().catch(() => undefined)
  }
}

// ---------------------------------------------------------------------------
// One-shot append
// ---------------------------------------------------------------------------

/**
 * Append frames to a journal file in one shot: opens a `JournalWriter`
 * (which recovers the file first), appends, closes, and returns the
 * materialized frames. Sequential calls are safe; for hot paths hold one
 * `JournalWriter` open instead of paying the recovery scan per batch.
 */
export async function appendJournal(path: string, entries: readonly JournalEntry[]): Promise<JournalFrame[]> {
  const writer = await JournalWriter.open(path)
  const frames = await writer.append(entries)
  await writer.close()
  return frames
}
