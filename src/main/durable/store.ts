/**
 * SelfImpulse — the recoverable key/value store.
 *
 * A crash-safe store assembled from the durable primitives of this
 * subsystem: the journal's CRC-framed WAL encoding, group-committed appends
 * (`GroupCommitLog`), digest-verified checkpoints, and deterministic replay
 * (`replay.ts`).
 *
 * ## Layout of one store directory
 *
 * ```text
 * wal.bin                        active write-ahead log
 * checkpoint.json                pointer to the newest verified checkpoint
 * checkpoints/ckpt-<seq>.json    full state snapshots (digest-verified)
 * ```
 *
 * ## WAL format
 *
 * One frame per record, using the journal's frame layout
 * `[4-byte BE length][4-byte BE CRC32][payload]`, where the payload is the
 * JSON of a record wrapper:
 *
 * ```json
 * { "v": 1, "tx": 3, "op": "put", "at": "…", "key": "…", "value": "<base64>" }
 * ```
 *
 * `op` is `begin`, `put`, `delete`, `commit`, `abort` or `checkpoint`. A
 * transaction is durable if and only if its `commit` frame is present and
 * CRC-valid; a transaction without a commit is discarded exactly like a
 * database discards one. Values ride base64 so the whole record stays
 * JSON-safe while byte-exact.
 *
 * ## Recovery
 *
 * 1. Load the newest CONSISTENT checkpoint: the pointer's target first, then
 *    a newest-first scan; every candidate is verified against its recorded
 *    state digest before it is trusted.
 * 2. Scan the WAL frame by frame (CRC + wrapper contract). A torn tail or an
 *    uncommitted trailing transaction is quarantined and truncated; a CRC
 *    mismatch mid-file is `STORAGE_CORRUPT` (evidence preserved, never
 *    silently repaired).
 * 3. Find the checkpoint marker frame in the WAL and replay every committed
 *    transaction after it, renumbering from the checkpoint watermark; with no
 *    marker the WAL predates or postdates the checkpoint wholesale and is
 *    replayed from the head under the same watermark skip-guard.
 *
 * ## Checkpoints and compaction
 *
 * `checkpoint()` appends a durable marker frame, writes the snapshot, flips
 * the pointer and prunes old snapshots. `compact()` additionally verifies the
 * snapshot on disk reproduces the live state, truncates the WAL and starts it
 * with a fresh marker, so the log never grows without bound.
 *
 * Public surface: `RecoverableStore`, `RecoverableStoreOptions`,
 * `StoreMutation`, `CheckpointInfo`, `StoreRecoveryReport`, `CompactResult`,
 * `validateStoreKey`, `validateStoreValue`, `stateDigestOf`, `WAL_FILENAME`,
 * `CHECKPOINT_POINTER_FILENAME`, `CHECKPOINTS_DIRNAME`.
 */
import { createHash } from 'node:crypto'
import { open, readFile, readdir, stat, unlink } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { SelfImpulseError } from '@shared/sovereign'
import { stableStringify } from '../sovereign-support/contracts'
import {
  assertNonEmptyString,
  atomicWriteFile,
  ensureDir,
  fsyncDir,
  isNodeError,
  isRecord,
  nowIso,
  quarantineRange,
  storageWriteError
} from '../sovereign-support/fs-utils'
import { FRAME_HEADER_BYTES, MAX_FRAME_BYTES, crc32, encodeRawFrame } from './journal'
import { GroupCommitLog } from './groupcommit'
import type { GroupCommitStats } from './groupcommit'
import type { Scheduler } from './scheduler'
import { applyEvent, newReplayState } from './replay'
import type { EventHandler, MutableReplayState, ReplayEvent, ReplayRegistry } from './replay'

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Active WAL file name inside a store directory. */
export const WAL_FILENAME = 'wal.bin'
/** Checkpoint pointer file name. */
export const CHECKPOINT_POINTER_FILENAME = 'checkpoint.json'
/** Directory holding checkpoint snapshots. */
export const CHECKPOINTS_DIRNAME = 'checkpoints'
/** Envelope version of checkpoint documents and pointers. */
export const STORE_FILE_VERSION = 1
/** UTF-8 byte cap of a store key. */
export const STORE_KEY_MAX_BYTES = 1024
/** Byte cap of a store value. */
export const STORE_VALUE_MAX_BYTES = 4 * 1024 * 1024

const WAL_RECORD_VERSION = 1
const CHECKPOINT_NAME_RE = /^ckpt-(\d{10})\.json$/

// ---------------------------------------------------------------------------
// Small validation helpers
// ---------------------------------------------------------------------------

/** Validate a store key (non-empty string, 1..1024 UTF-8 bytes). */
export function validateStoreKey(key: unknown): string {
  const name = assertNonEmptyString(key, 'store key', STORE_KEY_MAX_BYTES)
  if (Buffer.byteLength(name, 'utf8') > STORE_KEY_MAX_BYTES) {
    throw new SelfImpulseError('INVALID_INPUT', `store key exceeds ${STORE_KEY_MAX_BYTES} UTF-8 bytes`)
  }
  return name
}

/** Validate a store value (Uint8Array within the 4 MiB cap). */
export function validateStoreValue(value: unknown): Uint8Array {
  if (!(value instanceof Uint8Array)) {
    throw new SelfImpulseError('INVALID_INPUT', 'store value must be a Uint8Array')
  }
  if (value.length > STORE_VALUE_MAX_BYTES) {
    throw new SelfImpulseError('INVALID_INPUT', `store value exceeds the ${STORE_VALUE_MAX_BYTES}-byte cap`, {
      details: { bytes: value.length }
    })
  }
  return value
}

/** Strict base64: decode and re-encode must round-trip exactly. */
function decodeBase64(text: unknown, label: string): Buffer {
  if (typeof text !== 'string') {
    throw new SelfImpulseError('INVALID_INPUT', `${label} must be a base64 string`)
  }
  const decoded = Buffer.from(text, 'base64')
  if (decoded.toString('base64') !== text) {
    throw new SelfImpulseError('INVALID_INPUT', `${label} is not canonical base64`)
  }
  return decoded
}

/** SHA-256 hex digest over a state map (sorted keys, length-unambiguous). */
export function stateDigestOf(entries: ReadonlyMap<string, Uint8Array>): string {
  const hash = createHash('sha256')
  for (const key of [...entries.keys()].sort()) {
    hash.update(key, 'utf8')
    hash.update('\0')
    hash.update(entries.get(key) as Uint8Array)
    hash.update('\n')
  }
  return hash.digest('hex')
}

// ---------------------------------------------------------------------------
// WAL record wrappers
// ---------------------------------------------------------------------------

type WalOp = 'begin' | 'put' | 'delete' | 'commit' | 'abort' | 'checkpoint'

interface WalRecord {
  v: number
  tx: number
  op: WalOp
  at: string
  key?: string
  value?: string
  checkpointSeq?: number
  checkpointName?: string
}

const WAL_OPS: readonly WalOp[] = ['begin', 'put', 'delete', 'commit', 'abort', 'checkpoint']

/** Validate one decoded WAL record wrapper; throws INVALID_INPUT. */
function validateWalRecord(raw: unknown): WalRecord {
  if (!isRecord(raw)) {
    throw new SelfImpulseError('INVALID_INPUT', 'WAL record must be a plain object')
  }
  if (raw.v !== WAL_RECORD_VERSION) {
    throw new SelfImpulseError('INVALID_INPUT', `WAL record has unknown version ${String(raw.v)}`)
  }
  if (typeof raw.tx !== 'number' || !Number.isInteger(raw.tx) || raw.tx < 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'WAL record tx must be a non-negative integer')
  }
  if (!WAL_OPS.includes(raw.op as WalOp)) {
    throw new SelfImpulseError('INVALID_INPUT', `WAL record op "${String(raw.op)}" is not a WAL op`)
  }
  if (typeof raw.at !== 'string' || raw.at.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'WAL record at must be a non-empty ISO string')
  }
  const record = raw as unknown as WalRecord
  if (record.op === 'put' || record.op === 'delete') {
    validateStoreKey(record.key)
    if (record.op === 'put') decodeBase64(record.value, 'WAL put value')
  }
  if (record.op === 'checkpoint') {
    if (typeof record.checkpointSeq !== 'number' || !Number.isInteger(record.checkpointSeq) || record.checkpointSeq < 1) {
      throw new SelfImpulseError('INVALID_INPUT', 'WAL checkpoint record needs a positive checkpointSeq')
    }
    if (typeof record.checkpointName !== 'string' || !CHECKPOINT_NAME_RE.test(record.checkpointName)) {
      throw new SelfImpulseError('INVALID_INPUT', 'WAL checkpoint record needs a valid checkpointName')
    }
  }
  return record
}

/** One committed WAL transaction (begin … commit inclusive). */
interface WalTransaction {
  txId: number
  beginOffset: number
  endOffset: number
  records: WalRecord[]
}

/** A checkpoint marker frame. */
interface WalMarker {
  seq: number
  name: string
  offsetAfter: number
}

/** The full scan of one WAL file. */
interface WalScan {
  exists: boolean
  fileBytes: number
  /** End of the last closed unit (commit / abort / checkpoint). */
  validEndOffset: number
  lastCommitEndOffset: number
  transactions: WalTransaction[]
  abortedTxIds: number[]
  markers: WalMarker[]
  nextTxId: number
  /** A partial frame at EOF (crash artifact). */
  tornTail: boolean
  /** A complete transaction without its commit at EOF (discarded). */
  uncommittedTail: boolean
  /** Mid-file corruption: reported, never repaired. */
  corruption: { offset: number; message: string } | null
}

/** Scan a WAL file: frame CRCs, wrapper contracts and transaction structure. */
async function scanWal(path: string): Promise<WalScan> {
  let bytes: Buffer
  try {
    bytes = await readFile(path)
  } catch (e) {
    if (isNodeError(e, 'ENOENT')) {
      return {
        exists: false,
        fileBytes: 0,
        validEndOffset: 0,
        lastCommitEndOffset: 0,
        transactions: [],
        abortedTxIds: [],
        markers: [],
        nextTxId: 1,
        tornTail: false,
        uncommittedTail: false,
        corruption: null
      }
    }
    throw storageWriteError('cannot read WAL', e)
  }
  const transactions: WalTransaction[] = []
  const abortedTxIds: number[] = []
  const markers: WalMarker[] = []
  let offset = 0
  let validEndOffset = 0
  let lastCommitEndOffset = 0
  let maxTxId = 0
  let tornTail = false
  let corruption: WalScan['corruption'] = null
  let openTx: { txId: number; beginOffset: number; records: WalRecord[] } | null = null

  while (offset < bytes.length) {
    if (bytes.length - offset < FRAME_HEADER_BYTES) {
      tornTail = true
      break
    }
    const payloadLength = bytes.readUInt32BE(offset)
    const recordedCrc = bytes.readUInt32BE(offset + 4)
    if (payloadLength === 0 || payloadLength > MAX_FRAME_BYTES) {
      corruption = { offset, message: `WAL frame declares an invalid payload length ${payloadLength}` }
      break
    }
    const frameEnd = offset + FRAME_HEADER_BYTES + payloadLength
    if (frameEnd > bytes.length) {
      tornTail = true
      break
    }
    const payload = bytes.subarray(offset + FRAME_HEADER_BYTES, frameEnd)
    const actualCrc = crc32(payload)
    if (actualCrc !== recordedCrc) {
      corruption = {
        offset,
        message: `WAL frame CRC32 mismatch at offset ${offset} (recorded ${recordedCrc}, actual ${actualCrc})`
      }
      break
    }
    let record: WalRecord
    try {
      record = validateWalRecord(JSON.parse(payload.toString('utf8')) as unknown)
    } catch (e) {
      corruption = { offset, message: `WAL frame at offset ${offset} is invalid: ${e instanceof Error ? e.message : String(e)}` }
      break
    }
    switch (record.op) {
      case 'begin': {
        if (openTx !== null) {
          corruption = { offset, message: `WAL BEGIN at offset ${offset} while transaction ${openTx.txId} is still open` }
          break
        }
        maxTxId = Math.max(maxTxId, record.tx)
        openTx = { txId: record.tx, beginOffset: offset, records: [record] }
        break
      }
      case 'put':
      case 'delete': {
        if (openTx === null) {
          corruption = { offset, message: `WAL ${record.op} frame at offset ${offset} outside any transaction` }
          break
        }
        openTx.records.push(record)
        break
      }
      case 'commit': {
        if (openTx === null || openTx.txId !== record.tx) {
          corruption = { offset, message: `WAL COMMIT(${record.tx}) at offset ${offset} does not close an open transaction` }
          break
        }
        openTx.records.push(record)
        transactions.push({ txId: openTx.txId, beginOffset: openTx.beginOffset, endOffset: frameEnd, records: openTx.records })
        openTx = null
        validEndOffset = frameEnd
        lastCommitEndOffset = frameEnd
        break
      }
      case 'abort': {
        if (openTx === null || openTx.txId !== record.tx) {
          corruption = { offset, message: `WAL ABORT(${record.tx}) at offset ${offset} does not close an open transaction` }
          break
        }
        abortedTxIds.push(record.tx)
        openTx = null
        validEndOffset = frameEnd
        break
      }
      case 'checkpoint': {
        if (openTx !== null) {
          corruption = { offset, message: `WAL CHECKPOINT at offset ${offset} inside transaction ${openTx.txId}` }
          break
        }
        markers.push({ seq: record.checkpointSeq as number, name: record.checkpointName as string, offsetAfter: frameEnd })
        validEndOffset = frameEnd
        break
      }
    }
    if (corruption !== null) break
    offset = frameEnd
  }
  return {
    exists: true,
    fileBytes: bytes.length,
    validEndOffset,
    lastCommitEndOffset,
    transactions,
    abortedTxIds,
    markers,
    nextTxId: maxTxId + 1,
    tornTail,
    uncommittedTail: openTx !== null,
    corruption
  }
}

// ---------------------------------------------------------------------------
// Checkpoints
// ---------------------------------------------------------------------------

/** One verified checkpoint snapshot. */
export interface CheckpointInfo {
  seq: number
  name: string
  /** WAL offset the snapshot covers (replay starts after it). */
  walOffset: number
  /** Global transaction watermark the snapshot swallowed. */
  watermark: number
  entryCount: number
  stateDigest: string
  createdAt: string
  sizeBytes: number
}

interface CheckpointDocument {
  siVersion: number
  seq: number
  walOffset: number
  watermark: number
  entries: Record<string, string>
  stateDigest: string
  createdAt: string
}

interface CheckpointPointer {
  siVersion: number
  seq: number
  name: string
  walOffset: number
  watermark: number
  entryCount: number
  stateDigest: string
  savedAt: string
}

/** The loaded checkpoint: verified entries plus metadata. */
interface LoadedCheckpoint {
  info: CheckpointInfo
  entries: Map<string, Uint8Array>
}

/** The outcome of looking for a checkpoint on disk. */
interface CheckpointLoad {
  checkpoint: LoadedCheckpoint | null
  source: 'pointer' | 'scan' | 'none'
  /** A checkpoint pointer file exists (even if malformed). */
  pointerPresent: boolean
  issues: string[]
}

function checkpointsDir(dir: string): string {
  return join(dir, CHECKPOINTS_DIRNAME)
}

function checkpointPath(dir: string, name: string): string {
  return join(checkpointsDir(dir), name)
}

function pointerPath(dir: string): string {
  return join(dir, CHECKPOINT_POINTER_FILENAME)
}

function checkpointNameFor(seq: number): string {
  return `ckpt-${seq.toString(10).padStart(10, '0')}.json`
}

function checkpointSeqFromName(name: string): number | null {
  const match = CHECKPOINT_NAME_RE.exec(name)
  return match ? Number(match[1]) : null
}

/** Decode + verify one checkpoint document (shape, entries, state digest). */
function parseCheckpointDocument(raw: unknown, name: string): LoadedCheckpoint {
  if (!isRecord(raw) || raw.siVersion !== STORE_FILE_VERSION) {
    throw new SelfImpulseError('STORAGE_CORRUPT', `checkpoint ${name} has a malformed envelope`)
  }
  if (typeof raw.seq !== 'number' || !Number.isInteger(raw.seq) || raw.seq < 1) {
    throw new SelfImpulseError('STORAGE_CORRUPT', `checkpoint ${name} has an invalid seq`)
  }
  if (typeof raw.walOffset !== 'number' || !Number.isInteger(raw.walOffset) || raw.walOffset < 0) {
    throw new SelfImpulseError('STORAGE_CORRUPT', `checkpoint ${name} has an invalid WAL offset`)
  }
  if (typeof raw.watermark !== 'number' || !Number.isInteger(raw.watermark) || raw.watermark < 0) {
    throw new SelfImpulseError('STORAGE_CORRUPT', `checkpoint ${name} has an invalid watermark`)
  }
  if (!isRecord(raw.entries)) {
    throw new SelfImpulseError('STORAGE_CORRUPT', `checkpoint ${name} has no entries object`)
  }
  const entries = new Map<string, Uint8Array>()
  for (const [key, encoded] of Object.entries(raw.entries)) {
    validateStoreKey(key)
    entries.set(key, decodeBase64(encoded, `checkpoint ${name} entry ${key}`))
  }
  const digest = stateDigestOf(entries)
  if (raw.stateDigest !== digest) {
    throw new SelfImpulseError('STORAGE_CORRUPT', `checkpoint ${name} state digest mismatch`, {
      details: { stored: raw.stateDigest, computed: digest }
    })
  }
  if (typeof raw.createdAt !== 'string') {
    throw new SelfImpulseError('STORAGE_CORRUPT', `checkpoint ${name} has no createdAt`)
  }
  const bytes = Buffer.byteLength(stableStringify(raw), 'utf8')
  return {
    entries,
    info: {
      seq: raw.seq,
      name,
      walOffset: raw.walOffset,
      watermark: raw.watermark,
      entryCount: entries.size,
      stateDigest: digest,
      createdAt: raw.createdAt,
      sizeBytes: bytes
    }
  }
}

/** Read and verify one checkpoint file by name. */
async function readCheckpointFile(dir: string, name: string): Promise<LoadedCheckpoint> {
  let text: string
  try {
    text = await readFile(checkpointPath(dir, name), 'utf8')
  } catch (e) {
    if (isNodeError(e, 'ENOENT')) {
      throw new SelfImpulseError('NOT_FOUND', `checkpoint ${name} does not exist`)
    }
    throw storageWriteError(`cannot read checkpoint ${name}`, e)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text) as unknown
  } catch {
    throw new SelfImpulseError('STORAGE_CORRUPT', `checkpoint ${name} is not valid JSON`)
  }
  return parseCheckpointDocument(parsed, name)
}

/** Validate the pointer envelope; returns it or null when malformed. */
function parseCheckpointPointer(raw: unknown): CheckpointPointer | null {
  if (
    !isRecord(raw) ||
    raw.siVersion !== STORE_FILE_VERSION ||
    typeof raw.seq !== 'number' ||
    !Number.isInteger(raw.seq) ||
    raw.seq < 1 ||
    typeof raw.name !== 'string' ||
    checkpointSeqFromName(raw.name) !== raw.seq ||
    typeof raw.walOffset !== 'number' ||
    typeof raw.watermark !== 'number' ||
    typeof raw.entryCount !== 'number' ||
    typeof raw.stateDigest !== 'string' ||
    typeof raw.savedAt !== 'string'
  ) {
    return null
  }
  return raw as unknown as CheckpointPointer
}

/**
 * Load the newest CONSISTENT checkpoint: pointer target first (fully verified),
 * then a newest-first scan. Every candidate must reproduce its recorded state
 * digest. Issues are surfaced, never swallowed.
 */
async function loadNewestCheckpoint(dir: string): Promise<CheckpointLoad> {
  const issues: string[] = []
  let pointer: CheckpointPointer | null = null
  let pointerPresent = false
  let pointerText: string | null = null
  try {
    pointerText = await readFile(pointerPath(dir), 'utf8')
  } catch (e) {
    if (!isNodeError(e, 'ENOENT')) issues.push(`checkpoint pointer unreadable: ${e instanceof Error ? e.message : String(e)}`)
  }
  if (pointerText !== null) {
    pointerPresent = true
    try {
      pointer = parseCheckpointPointer(JSON.parse(pointerText) as unknown)
      if (pointer === null) issues.push('checkpoint pointer envelope is malformed')
    } catch {
      issues.push('checkpoint pointer is not valid JSON')
    }
  }
  if (pointer !== null) {
    try {
      const loaded = await readCheckpointFile(dir, pointer.name)
      if (loaded.info.seq !== pointer.seq || loaded.info.stateDigest !== pointer.stateDigest) {
        issues.push(`pointer disagrees with checkpoint ${pointer.name} (seq/digest mismatch)`)
      } else {
        return { checkpoint: loaded, source: 'pointer', pointerPresent, issues }
      }
    } catch (e) {
      issues.push(`pointer target ${pointer.name} failed verification: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  let names: string[]
  try {
    names = await readdir(checkpointsDir(dir))
  } catch {
    names = []
  }
  const candidates = names
    .map((name) => ({ name, seq: checkpointSeqFromName(name) }))
    .filter((c): c is { name: string; seq: number } => c.seq !== null)
    .sort((a, b) => b.seq - a.seq)
  for (const candidate of candidates) {
    try {
      return { checkpoint: await readCheckpointFile(dir, candidate.name), source: 'scan', pointerPresent, issues }
    } catch (e) {
      issues.push(`checkpoint ${candidate.name} failed verification: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  return { checkpoint: null, source: 'none', pointerPresent, issues }
}

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/** One mutation of a store batch. */
export type StoreMutation =
  | { op: 'put'; key: string; value: Uint8Array }
  | { op: 'delete'; key: string }

/** Options for `RecoverableStore.open`. */
export interface RecoverableStoreOptions {
  /** Store directory (created when missing). One store per directory. */
  dir: string
  /** Group-commit byte threshold for non-durable frames (default 64 KiB). */
  flushBytes?: number
  /** Group-commit idle flush interval in ms (0 = off, default). */
  flushIntervalMs?: number
  /** Time seam for the flush timer and tests. */
  scheduler?: Scheduler
  /** Auto-checkpoint after this many committed transactions (0 = off). */
  autoCheckpointEveryTxs?: number
  /** Checkpoints retained by prune (default 3; the live one is never pruned). */
  keepCheckpoints?: number
  /**
   * Copy a damaged WAL tail into the quarantine sidecar before truncating
   * (default true). When false the tail is still truncated (the writer must
   * continue at a clean boundary) but no evidence copy is kept.
   */
  repairTornTail?: boolean
}

/** What recovery found and did. */
export interface StoreRecoveryReport {
  checkpoint: CheckpointInfo | null
  checkpointSource: 'pointer' | 'scan' | 'none'
  replayedTransactions: number
  appliedEvents: number
  skippedEvents: number
  tornTail: boolean
  uncommittedTail: boolean
  /** Bytes truncated (and quarantined when repair is enabled) from the tail. */
  repairedBytes: number
  corruption: { offset: number; message: string } | null
  issues: string[]
  entryCount: number
  watermark: number
  stateDigest: string
}

/** The result of a compaction. */
export interface CompactResult {
  checkpoint: CheckpointInfo
  journalBytesBefore: number
  journalBytesAfter: number
  entriesPruned: number
}

// ---------------------------------------------------------------------------
// Internal recovery outcome + helpers
// ---------------------------------------------------------------------------

interface RecoveryOutcome {
  state: MutableReplayState
  report: StoreRecoveryReport
  nextTxId: number
  checkpointSeq: number
  /** Verified end of the WAL after any tail repair decision. */
  validEndOffset: number
  /** Bytes after the last closed unit that the writer must not append over. */
  damagedBytes: number
}

/** Built-in handlers: the store's state is a byte map. */
function storeRegistry(): ReplayRegistry {
  const put: EventHandler<{ key: string; value: Uint8Array }> = {
    validate(raw) {
      if (!isRecord(raw)) throw new SelfImpulseError('INVALID_INPUT', 'put event must be a plain object')
      validateStoreKey(raw.key)
      validateStoreValue(raw.value)
      return { key: raw.key as string, value: raw.value as Uint8Array }
    },
    apply(state, data) {
      state.data.set(data.key, data.value)
    }
  }
  const del: EventHandler<{ key: string }> = {
    validate(raw) {
      if (!isRecord(raw)) throw new SelfImpulseError('INVALID_INPUT', 'delete event must be a plain object')
      validateStoreKey(raw.key)
      return { key: raw.key as string }
    },
    apply(state, data) {
      state.data.delete(data.key)
    }
  }
  return { put: put as EventHandler<never>, delete: del as EventHandler<never> }
}

/** Encode a WAL record into its on-disk frame. */
function encodeWalRecord(record: WalRecord): Buffer {
  return encodeRawFrame(Buffer.from(stableStringify(record), 'utf8'))
}

/** Map one transaction's records into replay events sharing the tx seq. */
function transactionEvents(tx: WalTransaction, seq: number): ReplayEvent[] {
  const events: ReplayEvent[] = []
  for (const record of tx.records) {
    if (record.op === 'put') {
      events.push({
        seq,
        at: record.at,
        kind: 'put',
        data: { key: record.key, value: new Uint8Array(decodeBase64(record.value, 'WAL put value')) }
      })
    } else if (record.op === 'delete') {
      events.push({ seq, at: record.at, kind: 'delete', data: { key: record.key } })
    }
  }
  return events
}

function walPath(dir: string): string {
  return join(dir, WAL_FILENAME)
}

/** Open the WAL for writing, creating an empty one when missing. */
async function openWalHandle(dir: string): Promise<FileHandle> {
  const path = walPath(dir)
  try {
    return await open(path, 'r+')
  } catch (e) {
    if (!isNodeError(e, 'ENOENT')) throw storageWriteError('cannot open WAL', e)
    try {
      return await open(path, 'w+')
    } catch (e2) {
      throw storageWriteError('cannot create WAL', e2)
    }
  }
}

/**
 * The one recovery algorithm, shared by `open()` and `recover()`:
 * checkpoint load → WAL scan → tail decision → marker lookup → replay.
 * It never mutates the file; the caller performs the reported truncation.
 */
async function planRecovery(dir: string): Promise<RecoveryOutcome> {
  const load = await loadNewestCheckpoint(dir)
  const scan = await scanWal(walPath(dir))
  if (scan.corruption !== null) {
    throw new SelfImpulseError('STORAGE_CORRUPT', `WAL is corrupt: ${scan.corruption.message}`, {
      details: { dir, offset: scan.corruption.offset }
    })
  }
  const damagedBytes = scan.fileBytes - scan.validEndOffset
  const checkpoint = load.checkpoint
  /* A pointer or checkpoint marker proves the store once held checkpointed
   * state. When nothing verifies and the WAL holds no committed transaction
   * to replay, opening "empty" would silently serve data loss as a fresh
   * store (compaction truncates the WAL, so this is the total-loss case). */
  if (checkpoint === null && (load.pointerPresent || scan.markers.length > 0) && scan.transactions.length === 0) {
    throw new SelfImpulseError(
      'STORAGE_CORRUPT',
      'checkpoint state is unverifiable and the WAL holds no replayable history; refusing to open an empty store',
      {
        details: {
          dir,
          pointerPresent: load.pointerPresent,
          walMarkers: scan.markers.length,
          issues: load.issues
        }
      }
    )
  }
  let fromOffset = 0
  let startSeq = 1
  if (checkpoint !== null) {
    startSeq = checkpoint.info.watermark + 1
    const marker = [...scan.markers].reverse().find((m) => m.seq === checkpoint.info.seq) ?? null
    if (marker !== null) {
      fromOffset = marker.offsetAfter
      if (marker.offsetAfter !== checkpoint.info.walOffset) {
        load.issues.push(
          `checkpoint ${checkpoint.info.name} marker offset ${marker.offsetAfter} disagrees with its pointer offset ${checkpoint.info.walOffset}`
        )
      }
    } else {
      load.issues.push(`checkpoint ${checkpoint.info.name} has no marker in the WAL; replay starts at the head under its watermark`)
    }
  }
  const state = newReplayState(checkpoint !== null ? checkpoint.info.watermark : 0)
  if (checkpoint !== null) {
    for (const [key, value] of checkpoint.entries) state.data.set(key, value)
  }
  const registry = storeRegistry()
  const transactions = scan.transactions.filter((tx) => tx.beginOffset >= fromOffset)
  let seq = startSeq
  let applied = 0
  let skipped = 0
  for (const tx of transactions) {
    const events = transactionEvents(tx, seq)
    state.openSeq(seq)
    try {
      for (const event of events) {
        const result = applyEvent(state, event, registry)
        if (result.status === 'applied') applied += 1
        else skipped += 1
      }
    } finally {
      state.closeSeq()
    }
    // Count the transaction even when it carried no mutations: numbering
    // counts transactions, not events.
    state.watermark = Math.max(state.watermark, seq)
    seq += 1
  }
  const report: StoreRecoveryReport = {
    checkpoint: checkpoint !== null ? checkpoint.info : null,
    checkpointSource: load.source,
    replayedTransactions: transactions.length,
    appliedEvents: applied,
    skippedEvents: skipped,
    tornTail: scan.tornTail,
    uncommittedTail: scan.uncommittedTail,
    repairedBytes: 0,
    corruption: scan.corruption,
    issues: load.issues,
    entryCount: state.data.size,
    watermark: state.watermark,
    stateDigest: stateDigestOf(state.data as Map<string, Uint8Array>)
  }
  return { state, report, nextTxId: scan.nextTxId, checkpointSeq: checkpoint !== null ? checkpoint.info.seq : 0, validEndOffset: scan.validEndOffset, damagedBytes }
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

interface PendingCommit {
  txId: number
  seq: number
  records: WalRecord[]
  mutations: StoreMutation[]
  resolve(seq: number): void
  reject(error: Error): void
}

/**
 * The recoverable store. Open one per directory per process; concurrent
 * mutations are queued and group-committed (N transactions ride one write +
 * one fsync), and their in-memory effects apply in commit order only after
 * the bytes are durable (write-ahead rule).
 */
export class RecoverableStore {
  readonly dir: string
  private readonly options: {
    flushBytes: number
    flushIntervalMs: number
    autoCheckpointEveryTxs: number
    keepCheckpoints: number
    repairTornTail: boolean
    scheduler?: Scheduler
  }
  private readonly registry: ReplayRegistry
  private handle: FileHandle | null
  private log: GroupCommitLog | null
  private state: MutableReplayState
  private queue: PendingCommit[] = []
  private pumping: Promise<void> | null = null
  private nextTxId: number
  private committedBase: number
  private checkpointSeq: number
  private txsAtLastCheckpoint: number
  private lastReport: StoreRecoveryReport
  private closed = false
  /** Exclusive gate: checkpoint/compact/recover vs. new commits. */
  private exclusive: Promise<void> | null = null
  private autoCheckpointScheduled = false

  private constructor(dir: string, options: RecoverableStoreOptions, outcome: RecoveryOutcome, handle: FileHandle) {
    this.dir = dir
    this.options = {
      flushBytes: options.flushBytes ?? 64 * 1024,
      flushIntervalMs: options.flushIntervalMs ?? 0,
      autoCheckpointEveryTxs: options.autoCheckpointEveryTxs ?? 0,
      keepCheckpoints: options.keepCheckpoints ?? 3,
      repairTornTail: options.repairTornTail ?? true,
      ...(options.scheduler !== undefined ? { scheduler: options.scheduler } : {})
    }
    this.registry = storeRegistry()
    this.handle = handle
    this.state = outcome.state
    this.nextTxId = outcome.nextTxId
    this.committedBase = outcome.state.watermark
    this.checkpointSeq = outcome.checkpointSeq
    this.lastReport = outcome.report
    this.txsAtLastCheckpoint = this.committedBase
    this.log = this.newGroupLog(handle, outcome.validEndOffset)
  }

  /**
   * Open (or create) a store in `dir`: recover state from checkpoint + WAL,
   * repair a torn tail, and start the group-committed writer at the verified
   * end of the log.
   */
  static async open(options: RecoverableStoreOptions): Promise<RecoverableStore> {
    if (!isRecord(options)) {
      throw new SelfImpulseError('INVALID_INPUT', 'RecoverableStore.open requires an options object')
    }
    const dir = assertNonEmptyString(options.dir, 'store dir')
    await ensureDir(dir)
    const handle = await openWalHandle(dir)
    try {
      const outcome = await planRecovery(dir)
      outcome.report.repairedBytes = await repairWalTail(
        dir,
        handle,
        outcome.validEndOffset,
        outcome.damagedBytes,
        options.repairTornTail ?? true
      )
      return new RecoverableStore(dir, options, outcome, handle)
    } catch (e) {
      await handle.close().catch(() => undefined)
      throw e
    }
  }

  // -- recovery -------------------------------------------------------------

  /** Re-run recovery from disk, discarding queued (never committed) work. */
  async recover(): Promise<StoreRecoveryReport> {
    return this.runExclusive(async () => {
      this.assertOpen()
      await this.drainQueue()
      const log = this.log
      const handle = this.handle
      if (log === null || handle === null) throw new SelfImpulseError('INVALID_INPUT', 'store is closed')
      await log.sync()
      await log.close()
      const outcome = await planRecovery(this.dir)
      outcome.report.repairedBytes = await repairWalTail(
        this.dir,
        handle,
        outcome.validEndOffset,
        outcome.damagedBytes,
        this.options.repairTornTail
      )
      this.state = outcome.state
      this.nextTxId = outcome.nextTxId
      this.committedBase = outcome.state.watermark
      this.checkpointSeq = outcome.checkpointSeq
      this.txsAtLastCheckpoint = this.committedBase
      this.lastReport = outcome.report
      this.log = this.newGroupLog(handle, outcome.validEndOffset)
      return outcome.report
    })
  }

  /** The last recovery report (from open or the latest recover()). */
  lastRecovery(): StoreRecoveryReport {
    return this.lastReport
  }

  // -- reads ----------------------------------------------------------------

  get size(): number {
    return this.state.data.size
  }

  /** Global transaction watermark (seq of the last applied transaction). */
  get watermark(): number {
    return this.state.watermark
  }

  /** Sequence number of the newest durable checkpoint (0 when none). */
  get checkpointSequence(): number {
    return this.checkpointSeq
  }

  get isClosed(): boolean {
    return this.closed
  }

  has(key: string): boolean {
    this.assertOpen()
    return this.state.data.has(validateStoreKey(key))
  }

  /** A defensive copy of the value, or undefined. */
  get(key: string): Uint8Array | undefined {
    this.assertOpen()
    const value = this.state.data.get(validateStoreKey(key))
    return value === undefined ? undefined : new Uint8Array(value as Uint8Array)
  }

  /** Sorted key list. */
  keys(): string[] {
    this.assertOpen()
    return [...this.state.data.keys()].sort()
  }

  /** Hex SHA-256 of the committed state. */
  stateDigest(): string {
    return stateDigestOf(this.state.data as Map<string, Uint8Array>)
  }

  /** The WAL writer's syscall counters (null after close). */
  journalStats(): GroupCommitStats | null {
    return this.log === null ? null : this.log.stats()
  }

  // -- writes ---------------------------------------------------------------

  /** Durably set one key; resolves with the committed transaction seq. */
  put(key: string, value: Uint8Array): Promise<number> {
    return this.batch([{ op: 'put', key, value }])
  }

  /**
   * Durably delete one key; resolves with whether the key was present in the
   * committed state before the batch was queued.
   */
  async delete(key: string): Promise<boolean> {
    const existed = this.has(key)
    await this.batch([{ op: 'delete', key }])
    return existed
  }

  /**
   * Durably apply a group of mutations as ONE WAL transaction (all or
   * nothing), resolving with its seq. Concurrent batches are coalesced by the
   * group-commit log: every queued transaction rides one write + one fsync,
   * and effects apply in queue order only after the bytes are durable.
   */
  batch(mutations: readonly StoreMutation[]): Promise<number> {
    this.assertOpen()
    if (!Array.isArray(mutations) || mutations.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'batch requires a non-empty array of mutations')
    }
    const normalized: StoreMutation[] = mutations.map((m) => {
      if (!isRecord(m)) throw new SelfImpulseError('INVALID_INPUT', 'batch mutation must be a plain object')
      if (m.op === 'put') return { op: 'put', key: validateStoreKey(m.key), value: validateStoreValue(m.value) }
      if (m.op === 'delete') return { op: 'delete', key: validateStoreKey(m.key) }
      throw new SelfImpulseError('INVALID_INPUT', `batch mutation op "${String((m as { op?: unknown }).op)}" is not put|delete`)
    })
    // A mutation arriving during an exclusive operation (checkpoint,
    // compaction, recovery) waits for it, so a compaction can never truncate
    // bytes that were queued behind it. Waiters resume in call order.
    return this.waitForGate().then(() => this.enqueue(normalized))
  }

  /** Wait until no exclusive operation holds (or starts holding) the gate. */
  private async waitForGate(): Promise<void> {
    while (this.exclusive !== null) {
      await this.exclusive
    }
  }

  /** Assign the tx id + seq synchronously (queue order) and wake the pump. */
  private enqueue(mutations: readonly StoreMutation[]): Promise<number> {
    if (this.closed) return Promise.reject(new SelfImpulseError('INVALID_INPUT', 'store is closed'))
    const txId = this.nextTxId
    this.nextTxId += 1
    const seq = this.committedBase + 1
    this.committedBase = seq
    const at = nowIso()
    const records: WalRecord[] = [{ v: WAL_RECORD_VERSION, tx: txId, op: 'begin', at }]
    for (const mutation of mutations) {
      if (mutation.op === 'put') {
        records.push({
          v: WAL_RECORD_VERSION,
          tx: txId,
          op: 'put',
          at,
          key: mutation.key,
          value: Buffer.from(mutation.value).toString('base64')
        })
      } else {
        records.push({ v: WAL_RECORD_VERSION, tx: txId, op: 'delete', at, key: mutation.key })
      }
    }
    records.push({ v: WAL_RECORD_VERSION, tx: txId, op: 'commit', at })
    return new Promise<number>((resolve, reject) => {
      this.queue.push({ txId, seq, records, mutations: [...mutations], resolve, reject })
      this.kickPump()
    })
  }

  // -- checkpoints ----------------------------------------------------------

  /**
   * Write a checkpoint of the committed state: a durable marker frame in the
   * WAL, the snapshot file, the pointer flip, then retention pruning.
   */
  async checkpoint(): Promise<CheckpointInfo> {
    return this.runExclusive(() => this.checkpointLocked())
  }

  private async checkpointLocked(): Promise<CheckpointInfo> {
    this.assertOpen()
    await this.drainQueue()
    const log = this.log
    if (log === null) throw new SelfImpulseError('INVALID_INPUT', 'store is closed')
    const seq = this.checkpointSeq + 1
    const name = checkpointNameFor(seq)
    const marker = encodeWalRecord({
      v: WAL_RECORD_VERSION,
      tx: 0,
      op: 'checkpoint',
      at: nowIso(),
      checkpointSeq: seq,
      checkpointName: name
    })
    const offsetAfter = (await log.append(marker)) + marker.length
    const entries = this.state.data as Map<string, Uint8Array>
    const digest = stateDigestOf(entries)
    const document: CheckpointDocument = {
      siVersion: STORE_FILE_VERSION,
      seq,
      walOffset: offsetAfter,
      watermark: this.state.watermark,
      entries: Object.fromEntries(
        [...entries.entries()]
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([key, value]) => [key, Buffer.from(value).toString('base64')])
      ),
      stateDigest: digest,
      createdAt: nowIso()
    }
    const text = stableStringify(document, 2)
    await atomicWriteFile(checkpointPath(this.dir, name), text)
    const pointer: CheckpointPointer = {
      siVersion: STORE_FILE_VERSION,
      seq,
      name,
      walOffset: offsetAfter,
      watermark: this.state.watermark,
      entryCount: entries.size,
      stateDigest: digest,
      savedAt: nowIso()
    }
    await atomicWriteFile(pointerPath(this.dir), stableStringify(pointer, 2))
    this.checkpointSeq = seq
    this.txsAtLastCheckpoint = this.committedBase
    const info: CheckpointInfo = {
      seq,
      name,
      walOffset: offsetAfter,
      watermark: this.state.watermark,
      entryCount: entries.size,
      stateDigest: digest,
      createdAt: document.createdAt,
      sizeBytes: Buffer.byteLength(text, 'utf8')
    }
    await this.pruneCheckpoints()
    return info
  }

  /** Keep the newest `keepCheckpoints` snapshots, never the live one. */
  private async pruneCheckpoints(): Promise<number> {
    let names: string[]
    try {
      names = await readdir(checkpointsDir(this.dir))
    } catch {
      return 0
    }
    const files = names
      .map((name) => ({ name, seq: checkpointSeqFromName(name) }))
      .filter((c): c is { name: string; seq: number } => c.seq !== null)
      .sort((a, b) => b.seq - a.seq)
    if (files.length <= this.options.keepCheckpoints) return 0
    const live = checkpointNameFor(this.checkpointSeq)
    let removed = 0
    for (const file of files.slice(this.options.keepCheckpoints)) {
      if (file.name === live) continue
      try {
        await unlink(checkpointPath(this.dir, file.name))
        removed += 1
      } catch {
        // raced or read-only: a later prune retries
      }
    }
    if (removed > 0) await fsyncDir(checkpointsDir(this.dir))
    return removed
  }

  /**
   * Compact the WAL: checkpoint, verify the snapshot on disk reproduces the
   * live state, then truncate the log and restart it with a fresh marker.
   * A crash at any prefix is consistent: the checkpoint and its marker are
   * durable before the truncation, and an empty WAL replays from the
   * checkpoint watermark.
   */
  async compact(): Promise<CompactResult> {
    return this.runExclusive(async () => {
      this.assertOpen()
      const before = (await stat(walPath(this.dir))).size
      const liveDigest = this.stateDigest()
      const info = await this.checkpointLocked()
      const reloaded = await readCheckpointFile(this.dir, info.name)
      if (reloaded.info.stateDigest !== liveDigest || reloaded.info.watermark !== this.state.watermark) {
        throw new SelfImpulseError('CHECKPOINT_FAILED', 'compaction verification failed: the checkpoint does not reproduce the live state', {
          details: { expected: liveDigest, checkpoint: reloaded.info.stateDigest }
        })
      }
      const log = this.log
      const handle = this.handle
      if (log === null || handle === null) throw new SelfImpulseError('INVALID_INPUT', 'store is closed')
      await log.sync()
      await log.close()
      this.log = null
      await handle.truncate(0)
      await handle.sync()
      this.log = this.newGroupLog(handle, 0)
      await this.log.append(
        encodeWalRecord({
          v: WAL_RECORD_VERSION,
          tx: 0,
          op: 'checkpoint',
          at: nowIso(),
          checkpointSeq: info.seq,
          checkpointName: info.name
        })
      )
      this.nextTxId = 1
      const after = (await stat(walPath(this.dir))).size
      const pruned = await this.pruneCheckpoints()
      return { checkpoint: info, journalBytesBefore: before, journalBytesAfter: after, entriesPruned: pruned }
    })
  }

  // -- lifecycle ------------------------------------------------------------

  /** Drain and close the WAL handle. Later operations reject. */
  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    const log = this.log
    this.log = null
    const handle = this.handle
    this.handle = null
    if (log !== null) await log.close().catch(() => undefined)
    await this.drainQueue().catch(() => undefined)
    if (handle !== null) await handle.close().catch(() => undefined)
  }

  // -- internals ------------------------------------------------------------

  private newGroupLog(handle: FileHandle, startOffset: number): GroupCommitLog {
    return new GroupCommitLog(handle, startOffset, {
      flushBytes: this.options.flushBytes,
      flushIntervalMs: this.options.flushIntervalMs,
      ...(this.options.scheduler !== undefined ? { scheduler: this.options.scheduler } : {})
    })
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new SelfImpulseError('INVALID_INPUT', 'store is closed', { details: { dir: this.dir } })
    }
  }

  /** Queue one pump start (coalesced) that drains every pending commit. */
  private kickPump(): void {
    if (this.pumping !== null) return
    this.pumping = this.pump().finally(() => {
      this.pumping = null
      if (this.queue.length > 0) this.kickPump()
    })
  }

  /**
   * Drain the commit queue: encode every queued transaction, append the whole
   * group as ONE non-durable write, fsync once, then apply the in-memory
   * effects in queue order (write-ahead rule: state never leads the log).
   */
  private async pump(): Promise<void> {
    while (this.queue.length > 0) {
      const batch = this.queue
      this.queue = []
      const log = this.log
      if (log === null) {
        for (const item of batch) item.reject(new SelfImpulseError('INVALID_INPUT', 'store is closed'))
        return
      }
      const frames = batch.flatMap((item) => item.records.map((record) => encodeWalRecord(record)))
      try {
        await log.append(Buffer.concat(frames), { durable: false })
        await log.sync()
      } catch (e) {
        const error = e instanceof Error ? e : new SelfImpulseError('STORAGE_WRITE_FAILED', String(e))
        for (const item of batch) item.reject(error)
        return
      }
      for (const item of batch) {
        this.state.openSeq(item.seq)
        try {
          for (const mutation of item.mutations) {
            const event: ReplayEvent =
              mutation.op === 'put'
                ? { seq: item.seq, at: nowIso(), kind: 'put', data: { key: mutation.key, value: mutation.value } }
                : { seq: item.seq, at: nowIso(), kind: 'delete', data: { key: mutation.key } }
            applyEvent(this.state, event, this.registry)
          }
          this.state.watermark = Math.max(this.state.watermark, item.seq)
        } finally {
          this.state.closeSeq()
        }
        item.resolve(item.seq)
      }
      this.maybeAutoCheckpoint()
    }
  }

  /** Wait until every queued commit has settled (applied or rejected). */
  private async drainQueue(): Promise<void> {
    for (;;) {
      const pumping = this.pumping
      if (pumping === null && this.queue.length === 0) return
      if (pumping !== null) await pumping.catch(() => undefined)
      else await Promise.resolve()
    }
  }

  /**
   * Start an exclusive operation (checkpoint/compact/recover) behind every
   * earlier one. Mutations capture the gate before enqueueing, so nothing
   * they append can be truncated by a compaction that has already started.
   */
  private async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.exclusive ?? Promise.resolve()
    let release!: () => void
    const mine = new Promise<void>((resolve) => {
      release = resolve
    })
    this.exclusive = mine
    await previous
    try {
      return await fn()
    } finally {
      // Clear the gate only if no later exclusive operation already queued
      // behind us; waiters resume in call order either way.
      if (this.exclusive === mine) this.exclusive = null
      release()
    }
  }

  /** Trigger an asynchronous auto-checkpoint outside the pump's own stack. */
  private maybeAutoCheckpoint(): void {
    if (this.options.autoCheckpointEveryTxs <= 0) return
    if (this.committedBase - this.txsAtLastCheckpoint < this.options.autoCheckpointEveryTxs) return
    if (this.autoCheckpointScheduled) return
    this.autoCheckpointScheduled = true
    // Detached: the pump must never await a checkpoint that awaits the pump.
    queueMicrotask(() => {
      void this.runExclusive(() => this.checkpointLocked())
        .catch(() => undefined)
        .finally(() => {
          this.autoCheckpointScheduled = false
        })
    })
  }
}

// ---------------------------------------------------------------------------
// Tail repair
// ---------------------------------------------------------------------------

/**
 * Quarantine (when enabled) and truncate the damaged WAL tail so the writer
 * continues at a clean boundary. Returns the truncated byte count.
 */
async function repairWalTail(dir: string, handle: FileHandle, validEnd: number, damagedBytes: number, keepEvidence: boolean): Promise<number> {
  if (damagedBytes <= 0) return 0
  if (keepEvidence) {
    const quarantined = await quarantineRange(walPath(dir), validEnd)
    if (quarantined !== null) return damagedBytes
  }
  try {
    await handle.truncate(validEnd)
    await handle.sync()
  } catch (e) {
    throw storageWriteError('cannot truncate damaged WAL tail', e)
  }
  return damagedBytes
}
