/**
 * One-round exchange over an injected transport.
 *
 * The transport is a port, not code in this module: `send(message)` delivers
 * one JSON-safe message to the peer and resolves with their JSON-safe answer.
 * A real transport (IPC, a paired-device channel, a relay) plugs in here; the
 * tests plug in an in-process one. This module never opens a socket.
 *
 * Every message is sealed with ciphercore's AEAD under the device pair's
 * exchange key, and the clear-text routing header `(kind, from, seq)` is bound
 * into the AAD: a transport can read the header, but nobody can edit it
 * without failing authentication. `seq` is each device's persisted send
 * counter (reserved before sending), and the receiver accepts it strictly
 * monotonically - a replayed message is refused after authentication, never
 * before (an unauthenticated header must not burn a seq).
 *
 * Protocol (one request/response round):
 *
 *   request  { v, kind: 'exchange', from, want: {stream -> seq}, entries }
 *   response { v, kind: 'exchange.response', from, entries, appliedThrough, ... }
 *
 *   want    - "send me everything with seq > this per stream" (receive cursors)
 *   entries - the sender's journal records since the peer's last ack, capped
 *   acks    - appliedThrough, per-stream highest seq the peer applied
 *
 * Both halves share the same validation and merge: a peer is just another
 * journal with the same rules. The request batch is validated leniently (an
 * already-known record is deduped: a one-round ack lag is normal), the
 * response batch strictly (a stale record inside a fresh, authenticated
 * envelope is a protocol violation).
 */
import { canonicalJson } from '@shared/contracts'
import { utf8 } from '../../ciphercore'
import { openBytesFromText, resolveExchangeKey, sealBytesToText, type SyncJournalKeySource } from './crypto'
import type { DeviceCursorStore } from './deviceCursor'
import { SyncJournalError } from './errors'
import { DEVICE_ID_PATTERN, type JsonValue, type SyncEntry, type SyncEntryInput, SYNC_STREAM_PATTERN, type SyncJournal } from './journal'
import { validateBatch, type StreamMergeTally, type SyncMergeEngine } from './merge'

/** Default cap on entries per exchange batch (request AND response). */
export const EXCHANGE_MAX_BATCH_DEFAULT = 512

/** Exchange protocol version (a mismatch is refused before decryption). */
export const EXCHANGE_PROTOCOL_VERSION = 1

/** A hostile cursor map larger than this is refused, not iterated. */
const MAX_CURSOR_STREAMS = 128

export type ExchangeKind = 'exchange' | 'exchange.response'

/** What a transport reports; it never throws (a throwing transport is a bug). */
export type SyncTransportResult =
  | { readonly ok: true; readonly value: JsonValue }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } }

/**
 * The transport seam. `send` carries ONLY sealed messages - a compliant
 * transport cannot read, let alone modify, what it delivers.
 */
export interface SyncTransportPort {
  send(message: JsonValue): Promise<SyncTransportResult>
}

/** The clear-text routing envelope (its fields are authenticated via AAD). */
export interface SealedExchangeMessage {
  readonly v: 1
  readonly kind: ExchangeKind
  readonly from: string
  readonly seq: number
  readonly box: string
}

interface ExchangeRequestPayload {
  readonly v: 1
  readonly kind: 'exchange'
  readonly from: string
  readonly want: Record<string, number>
  readonly entries: readonly SyncEntry[]
}

interface ExchangeResponsePayload {
  readonly v: 1
  readonly kind: 'exchange.response'
  readonly from: string
  readonly entries: readonly SyncEntry[]
  readonly appliedThrough: Record<string, number>
  readonly applied: number
  readonly conflicts: number
  readonly conflictsDropped: number
}

/** What one client exchange decided. */
export interface ExchangeOutcome {
  readonly pushed: number
  readonly pulled: number
  readonly applied: number
  readonly conflicts: number
  readonly conflictsDropped: number
  readonly hookFailures: number
  readonly perStream: ReadonlyArray<StreamMergeTally>
}

/* ── Wire plumbing ────────────────────────────────────────────────────── */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSealedExchangeMessage(value: unknown): value is SealedExchangeMessage {
  if (!isRecord(value)) return false
  if (value['v'] !== 1) return false
  if (value['kind'] !== 'exchange' && value['kind'] !== 'exchange.response') return false
  if (typeof value['from'] !== 'string' || !DEVICE_ID_PATTERN.test(value['from'])) return false
  if (typeof value['seq'] !== 'number' || !Number.isSafeInteger(value['seq']) || value['seq'] <= 0) return false
  return typeof value['box'] === 'string' && value['box'].length > 0
}

function messageAad(kind: ExchangeKind, from: string, seq: number): Uint8Array {
  return utf8(canonicalJson(['selfimpulse/sync-journal/exchange/v1', kind, from, seq]))
}

/**
 * Seal one exchange message. Exported for transport fixtures and protocol
 * tests (a hostile transport is exactly a peer that can seal but not read).
 */
export function sealExchangeMessage(
  key: Uint8Array,
  kind: ExchangeKind,
  from: string,
  seq: number,
  payload: unknown
): SealedExchangeMessage {
  const box = sealBytesToText(key, messageAad(kind, from, seq), utf8(canonicalJson(payload)))
  return { v: 1, kind, from, seq, box }
}

/**
 * Authenticate + decrypt one message. Shape and routing fields are checked
 * before the AEAD; a header edit then fails authentication because the same
 * fields are the AAD.
 */
function openMessage(
  key: Uint8Array,
  wire: unknown,
  expectedFrom: string,
  expectedKind: ExchangeKind
): { seq: number; payload: unknown } {
  if (!isSealedExchangeMessage(wire)) {
    throw new SyncJournalError('syncJournal/exchange-invalid', 'message is not a sealed exchange envelope')
  }
  if (wire.from !== expectedFrom) {
    throw new SyncJournalError('syncJournal/exchange-invalid', `message claims sender ${wire.from}, expected ${expectedFrom}`, {
      from: wire.from
    })
  }
  if (wire.kind !== expectedKind) {
    throw new SyncJournalError('syncJournal/exchange-invalid', `message kind ${wire.kind} is not ${expectedKind}`, {
      kind: wire.kind
    })
  }
  let plain: Uint8Array
  try {
    plain = openBytesFromText(key, messageAad(wire.kind, wire.from, wire.seq), wire.box)
  } catch (cause) {
    throw new SyncJournalError('syncJournal/exchange-invalid', 'message failed authentication', {
      from: wire.from,
      seq: wire.seq
    }, cause)
  }
  try {
    return { seq: wire.seq, payload: JSON.parse(new TextDecoder().decode(plain)) as unknown }
  } catch (cause) {
    throw new SyncJournalError('syncJournal/exchange-invalid', 'message decrypted to non-JSON', {}, cause)
  }
}

/**
 * Coerce an untrusted cursor map to per-stream non-negative integers. Unknown
 * stream shapes are dropped (they can only ever name streams this app does not
 * have); an absurdly large map is refused instead of iterated.
 */
export function sanitizeCursors(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {}
  if (raw === undefined || raw === null) return out
  if (typeof raw !== 'object' || Array.isArray(raw)) return out
  const entries = Object.entries(raw)
  if (entries.length > MAX_CURSOR_STREAMS) {
    throw new SyncJournalError('syncJournal/exchange-invalid', `cursor map has ${entries.length} streams, over ${MAX_CURSOR_STREAMS}`, {
      streams: entries.length
    })
  }
  for (const [stream, seq] of entries) {
    if (!SYNC_STREAM_PATTERN.test(stream)) continue
    if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq <= 0) continue
    out[stream] = seq
  }
  return out
}

/** Max-merge two cursor maps (never regresses). */
function maxMerge(a: Readonly<Record<string, number>>, b: Readonly<Record<string, number>>): Record<string, number> {
  const out: Record<string, number> = { ...a }
  for (const [stream, seq] of Object.entries(b)) out[stream] = Math.max(out[stream] ?? 0, seq)
  return out
}

function checkDeviceId(deviceId: unknown): string {
  if (typeof deviceId !== 'string' || !DEVICE_ID_PATTERN.test(deviceId)) {
    throw new SyncJournalError('syncJournal/invalid-entry', 'device id does not match the device id pattern', {
      field: 'deviceId'
    })
  }
  return deviceId
}

function parseRequestPayload(raw: unknown, expectedFrom: string): ExchangeRequestPayload {
  if (!isRecord(raw)) throw new SyncJournalError('syncJournal/exchange-invalid', 'request payload is not an object')
  if (raw['v'] !== EXCHANGE_PROTOCOL_VERSION) {
    throw new SyncJournalError('syncJournal/exchange-invalid', `unsupported request version ${String(raw['v'])}`)
  }
  if (raw['kind'] !== 'exchange') {
    throw new SyncJournalError('syncJournal/exchange-invalid', `unexpected request kind ${String(raw['kind'])}`)
  }
  if (raw['from'] !== expectedFrom) {
    throw new SyncJournalError('syncJournal/exchange-invalid', 'request payload sender disagrees with its header')
  }
  if (!Array.isArray(raw['entries'])) {
    throw new SyncJournalError('syncJournal/exchange-invalid', 'request entries must be an array')
  }
  return {
    v: 1,
    kind: 'exchange',
    from: expectedFrom,
    want: sanitizeCursors(raw['want']),
    entries: raw['entries'] as SyncEntry[]
  }
}

function parseResponsePayload(raw: unknown, expectedFrom: string): ExchangeResponsePayload {
  if (!isRecord(raw)) throw new SyncJournalError('syncJournal/exchange-invalid', 'response payload is not an object')
  if (raw['v'] !== EXCHANGE_PROTOCOL_VERSION) {
    throw new SyncJournalError('syncJournal/exchange-invalid', `unsupported response version ${String(raw['v'])}`)
  }
  if (raw['kind'] !== 'exchange.response') {
    throw new SyncJournalError('syncJournal/exchange-invalid', `unexpected response kind ${String(raw['kind'])}`)
  }
  if (raw['from'] !== expectedFrom) {
    throw new SyncJournalError('syncJournal/exchange-invalid', 'response payload sender disagrees with its header')
  }
  if (!Array.isArray(raw['entries'])) {
    throw new SyncJournalError('syncJournal/exchange-invalid', 'response entries must be an array')
  }
  const count = (field: string): number => {
    const value = raw[field]
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0
  }
  return {
    v: 1,
    kind: 'exchange.response',
    from: expectedFrom,
    entries: raw['entries'] as SyncEntry[],
    appliedThrough: sanitizeCursors(raw['appliedThrough']),
    applied: count('applied'),
    conflicts: count('conflicts'),
    conflictsDropped: count('conflictsDropped')
  }
}

/* ── The exchange ─────────────────────────────────────────────────────── */

export interface SyncExchangeOptions {
  /** This device's id (drives `origin` checks and key derivation). */
  readonly deviceId: string
  readonly journal: SyncJournal
  readonly merge: SyncMergeEngine
  readonly cursors: DeviceCursorStore
  readonly transport: SyncTransportPort
  readonly keySource: SyncJournalKeySource
  /** Batch cap per direction (default 512). */
  readonly maxBatch?: number
}

/**
 * The exchange engine: one instance per device process. Both halves are
 * symmetric - the same validation and merge run on either side.
 */
export class SyncExchange {
  private readonly deviceId: string
  private readonly journal: SyncJournal
  private readonly merge: SyncMergeEngine
  private readonly cursors: DeviceCursorStore
  private readonly transport: SyncTransportPort
  private readonly keySource: SyncJournalKeySource
  private readonly maxBatch: number

  constructor(options: SyncExchangeOptions) {
    if (options === null || typeof options !== 'object') {
      throw new SyncJournalError('syncJournal/invalid-entry', 'SyncExchange needs an options object')
    }
    this.deviceId = checkDeviceId(options.deviceId)
    this.journal = options.journal
    this.merge = options.merge
    this.cursors = options.cursors
    this.transport = options.transport
    this.keySource = options.keySource
    const maxBatch = options.maxBatch ?? EXCHANGE_MAX_BATCH_DEFAULT
    if (!Number.isSafeInteger(maxBatch) || maxBatch < 1) {
      throw new SyncJournalError('syncJournal/invalid-entry', 'maxBatch must be a positive integer')
    }
    this.maxBatch = maxBatch
  }

  /**
   * Append a local mutation and merge it through the identical LWW path a
   * foreign record takes. The origin is forced to this device - a local
   * append claiming a foreign origin would poison the tiebreak, so the
   * caller's opinion is ignored, not trusted.
   *
   * Applying locally is not optional: the applied state is the merged view
   * both devices converge on. If local writes skipped it, a local record
   * could lose against a stale foreign one on this machine while winning on
   * the peer - divergence in exactly the case LWW exists to prevent.
   */
  async appendLocal(input: SyncEntryInput): Promise<SyncEntry> {
    const entry = await this.journal.append({ ...input, origin: this.deviceId })
    await this.merge.applyBatch([entry])
    return entry
  }

  /**
   * Exchange with one peer over the injected transport. Cursors advance only
   * after a fully validated round; any failure is typed and leaves the local
   * state consistent.
   */
  async exchange(peerDeviceId: string): Promise<ExchangeOutcome> {
    const peer = checkDeviceId(peerDeviceId)
    if (peer === this.deviceId) {
      throw new SyncJournalError('syncJournal/exchange-invalid', 'a device cannot exchange with itself')
    }
    const cursors = await this.cursors.get(peer)
    const want: Record<string, number> = { ...cursors.recv }
    const push = this.journal.exportSince(cursors.ack).slice(0, this.maxBatch)
    const seq = await this.cursors.nextSendSeq(peer)
    const key = await resolveExchangeKey(this.keySource, this.deviceId, peer)
    const request: ExchangeRequestPayload = {
      v: 1,
      kind: 'exchange',
      from: this.deviceId,
      want,
      entries: push
    }
    const message = sealExchangeMessage(key, 'exchange', this.deviceId, seq, request)
    const delivered = await this.transport.send(message as unknown as JsonValue)
    if (!delivered.ok) {
      throw new SyncJournalError('syncJournal/transport-failed', `transport refused: ${delivered.error.message}`, {
        code: delivered.error.code
      })
    }
    const opened = openMessage(key, delivered.value, peer, 'exchange.response')
    // Replay defence only after authentication: an unauthenticated header
    // must never burn a legitimate sequence number.
    await this.cursors.acceptPeerSeq(peer, opened.seq)
    const response = parseResponsePayload(opened.payload, peer)
    const validation = validateBatch(response.entries, want, { strict: true, maxBatch: this.maxBatch })
    const outcome = await this.merge.applyBatch(validation.fresh)
    await this.cursors.mergeRecv(peer, maxMerge(outcome.appliedThrough, validation.knownThrough))
    await this.cursors.mergeAck(peer, response.appliedThrough)
    return {
      pushed: push.length,
      pulled: validation.fresh.length,
      applied: outcome.applied,
      conflicts: outcome.conflicts,
      conflictsDropped: outcome.conflictsDropped,
      hookFailures: outcome.hookFailures,
      perStream: outcome.perStream
    }
  }

  /**
   * Serve one sealed request (the other half of the protocol). A transport
   * server, a relay, or a test hands the raw wire message here; it opens it,
   * applies the request batch with the same rules, and returns a sealed reply.
   */
  async serveExchange(wire: JsonValue, peerDeviceId: string): Promise<JsonValue> {
    const peer = checkDeviceId(peerDeviceId)
    if (peer === this.deviceId) {
      throw new SyncJournalError('syncJournal/exchange-invalid', 'a device cannot serve itself')
    }
    const key = await resolveExchangeKey(this.keySource, this.deviceId, peer)
    const opened = openMessage(key, wire, peer, 'exchange')
    await this.cursors.acceptPeerSeq(peer, opened.seq)
    const request = parseRequestPayload(opened.payload, peer)
    const cursors = await this.cursors.get(peer)
    const myWant: Record<string, number> = { ...cursors.recv }
    const validation = validateBatch(request.entries, myWant, { strict: false, maxBatch: this.maxBatch })
    const outcome = await this.merge.applyBatch(validation.fresh)
    const appliedThrough = maxMerge(outcome.appliedThrough, validation.knownThrough)
    await this.cursors.mergeRecv(peer, appliedThrough)
    // Their want statement doubles as their ack of our records: everything
    // they have received from us.
    await this.cursors.mergeAck(peer, sanitizeCursors(request.want))
    const response: ExchangeResponsePayload = {
      v: 1,
      kind: 'exchange.response',
      from: this.deviceId,
      entries: this.journal.exportSince(sanitizeCursors(request.want)).slice(0, this.maxBatch),
      appliedThrough,
      applied: outcome.applied,
      conflicts: outcome.conflicts,
      conflictsDropped: outcome.conflictsDropped
    }
    const seq = await this.cursors.nextSendSeq(peer)
    return sealExchangeMessage(key, 'exchange.response', this.deviceId, seq, response) as unknown as JsonValue
  }
}
