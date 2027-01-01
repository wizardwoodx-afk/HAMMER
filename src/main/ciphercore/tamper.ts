/**
 * SelfImpulse — the tamper-evident log (ciphercore).
 *
 * The audit trail of record. Every consequential event in the app — tool
 * calls, approvals, policy decisions, key rotations, egress decisions —
 * lands here with three properties regulators and incident responders
 * actually need (GDPR Art. 30, EU AI Act Art. 12, SOC 2 CC6.1, ISO 27001
 * A.12.4):
 *
 * 1. **Hash-chained.** `mac_n = HMAC-SHA256(chainKey, seq ‖ ts ‖ stream ‖
 *    body ‖ mac_{n-1})`. Editing, deleting or reordering any entry breaks
 *    every subsequent MAC.
 * 2. **Signed segments.** Every `sealEvery` entries (or explicit `seal()`),
 *    an Ed25519 signature covers `{stream, fromSeq, toSeq, headMac,
 *    sealedAt}` and is persisted in the anchor file. A stolen chain key is
 *    not enough to rewrite history — the signature key stays in the
 *    sphragis identity store.
 * 3. **Truncation-evident.** The anchor records the sealed head. A log
 *    that ends early fails `verify()` at the anchor mismatch even when
 *    the attacker truncated at a segment boundary.
 *
 * The chain key and the signing key derive from the ciphercore key
 * hierarchy (audit domain), so an encrypted-at-rest log is the default,
 * not an option: `bodyCipher` seals the body with an envelope from the
 * `audit` domain before it ever hits disk.
 *
 * Public surface: `TamperLog`, `LogEntry`, `SealRecord`, `VerifyReport`,
 * `VerifyFinding`, `CHUNK_MAGIC`, `LOG_VERSION`.
 */

import { createHmac, createPublicKey, sign as edSign, verify as edVerify, generateKeyPairSync, KeyObject } from 'node:crypto'
import { mkdir, readFile, rename, writeFile, open } from 'node:fs/promises'
import { join } from 'node:path'
import { SelfImpulseError } from '@shared/sovereign'
import { concat, constantTimeEqual, toHex, u32le, u64le, utf8 } from './bytes'
import { seal as aeadSeal, open as aeadOpen, type SealedBox } from './aead'

/** Log format version. */
export const LOG_VERSION = 1
/** Entries per signed segment by default. */
export const DEFAULT_SEAL_EVERY = 256

const SEQ_WIDTH = 8
const MAC_BYTES = 32

/** One persisted entry. */
export interface LogEntry {
  /** Monotonic sequence, starts at 1. */
  seq: number
  /** ISO timestamp (set by the append call). */
  ts: string
  /** Stream name, e.g. `audit/tool-calls`. */
  stream: string
  /** Opaque JSON body (intent, reasoning, consequence payload). */
  body: Record<string, unknown>
  /** Hex of this entry's chain MAC. */
  mac: string
}

/** A persisted segment seal. */
export interface SealRecord {
  stream: string
  fromSeq: number
  toSeq: number
  headMac: string
  sealedAt: string
  /** Ed25519 signature over the canonical seal record. */
  signature: string
}

/** Result of `verify()`. */
export interface VerifyFinding {
  kind: 'gap' | 'mac-mismatch' | 'reordered' | 'truncated' | 'bad-seal' | 'unsealed-tail'
  fromSeq: number
  detail: string
}

export interface VerifyReport {
  ok: boolean
  entries: number
  seals: number
  findings: VerifyFinding[]
  headSeq: number
}

/** Sealer seam: returns the audit chain key + signing key. */
export interface AuditKeySource {
  /** 32-byte chain HMAC key for the stream. */
  chainKeyFor(stream: string): Uint8Array
  /** Ed25519 private key object for sealing. */
  signingKey(): KeyObject
  /** Ed25519 public key for verification (raw 32 bytes). */
  verifyingKeyRaw(): Uint8Array
  /** Seal a body: returns envelope wire bytes for at-rest encryption. */
  encryptBody(stream: string, plain: Uint8Array): Promise<Uint8Array>
  /** Inverse of `encryptBody`. */
  decryptBody(stream: string, wire: Uint8Array): Promise<Uint8Array>
}

interface EntryFileRow {
  seq: number
  ts: string
  stream: string
  /** Encrypted body wire (base64url). */
  body: string
  mac: string
}

interface AnchorFile {
  version: number
  stream: string
  seals: SealRecord[]
  /** Highest seq that the app observed at last close (truncation floor). */
  headSeq: number
  /** Ed25519 signature over the anchor head (never over attacker-chosen fields alone). */
  headSignature?: string
}

const ANCHOR_VERSION = 1

/**
 * Append-only, hash-chained, segment-signed event log with encrypted
 * bodies. One instance per stream. All writes are serialized through an
 * internal promise chain and fsynced before the append returns.
 */
export class TamperLog {
  readonly #dir: string
  readonly #stream: string
  readonly #keys: AuditKeySource
  readonly #sealEvery: number
  #queue: Promise<unknown> = Promise.resolve()
  #entries: LogEntry[] = []
  #seals: SealRecord[] = []
  #headSeq = 0
  #lastMac = utf8('selfimpulse/tamper/genesis')
  /** Anchor as loaded from disk (its signed head is verified separately). */
  #anchor: AnchorFile | null = null

  constructor(opts: {
    dir: string
    stream: string
    keys: AuditKeySource
    sealEvery?: number
  }) {
    if (typeof opts?.dir !== 'string' || opts.dir.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'TamperLog: dir required')
    }
    if (typeof opts?.stream !== 'string' || !/^[a-z][a-z0-9./-]{0,127}$/.test(opts.stream)) {
      throw new SelfImpulseError('INVALID_INPUT', 'TamperLog: stream must match [a-z][a-z0-9./-]{0,127}')
    }
    if (!opts?.keys || typeof opts.keys.chainKeyFor !== 'function') {
      throw new SelfImpulseError('INVALID_INPUT', 'TamperLog: AuditKeySource required')
    }
    this.#dir = opts.dir
    this.#stream = opts.stream
    this.#keys = opts.keys
    this.#sealEvery = opts.sealEvery ?? DEFAULT_SEAL_EVERY
    if (!Number.isInteger(this.#sealEvery) || this.#sealEvery < 8 || this.#sealEvery > 65536) {
      throw new SelfImpulseError('INVALID_INPUT', 'TamperLog: sealEvery out of range 8..65536')
    }
  }

  /** Load the stream from disk, verifying the chain and seals. */
  async load(): Promise<VerifyReport> {
    return this.enqueue(async () => {
      await mkdir(this.#dir, { recursive: true })
      const report = await this.loadAndVerify()
      return report
    })
  }

  /**
   * Append an entry. `body` must be JSON (validated). Returns the entry
   * with its MAC. Every append is durable (fsync) before returning.
   */
  async append(body: Record<string, unknown>, at?: string): Promise<LogEntry> {
    return this.enqueue(async () => {
      const seq = this.#headSeq + 1
      const ts = at ?? new Date().toISOString()
      if (typeof ts !== 'string' || ts.length === 0) {
        throw new SelfImpulseError('INVALID_INPUT', 'TamperLog: timestamp required')
      }
      // JSON-safety of the body is part of the MAC, so canonicalize here.
      const canonical = JSON.stringify(body)
      if (canonical === undefined) {
        throw new SelfImpulseError('INVALID_INPUT', 'TamperLog: body is not JSON')
      }
      const mac = this.entryMac(seq, ts, canonical, this.#lastMac)
      const entry: LogEntry = { seq, ts, stream: this.#stream, body, mac }
      const wire = await this.#keys.encryptBody(this.#stream, utf8(canonical))
      const row: EntryFileRow = {
        seq,
        ts,
        stream: this.#stream,
        body: Buffer.from(wire.buffer, wire.byteOffset, wire.byteLength).toString('base64url'),
        mac
      }
      await this.appendRow(row)
      this.#entries.push(entry)
      this.#headSeq = seq
      this.#lastMac = fromHex(entry.mac)
      if (seq % this.#sealEvery === 0) {
        // Already inside the queue: seal in place (enqueueing seal() here
        // would wait on this very append and deadlock).
        await this.sealLocked()
      }
      return entry
    })
  }

  /** Explicitly seal the current tail (used at clean shutdown). */
  async seal(): Promise<SealRecord> {
    return this.enqueue(() => this.sealLocked())
  }

  /** Seal body; the caller holds the write queue. */
  private async sealLocked(): Promise<SealRecord> {
    if (this.#entries.length === 0) {
      throw new SelfImpulseError('CIPHERCORE_STATE', 'TamperLog: nothing to seal')
    }
    const last = this.#entries[this.#entries.length - 1]!
    const from = this.#seals.length > 0 ? this.#seals[this.#seals.length - 1]!.toSeq + 1 : 1
    const record: Omit<SealRecord, 'signature'> = {
      stream: this.#stream,
      fromSeq: from,
      toSeq: last.seq,
      headMac: last.mac,
      sealedAt: new Date().toISOString()
    }
    const signature = edSign(null, canonicalSeal(record), this.#keys.signingKey())
    const seal: SealRecord = { ...record, signature: signature.toString('base64url') }
    this.#seals.push(seal)
    await this.persistAnchor()
    return seal
  }

  /** Full integrity verification of the loaded log. */
  async verify(): Promise<VerifyReport> {
    return this.enqueue(() => Promise.resolve(this.verifyInMemory()))
  }

  private verifyInMemory(): VerifyReport {
    const findings: VerifyFinding[] = []
    let expectSeq = 1
    let lastMac = utf8('selfimpulse/tamper/genesis')
    for (const entry of this.#entries) {
      if (entry.seq !== expectSeq) {
        findings.push({
          kind: entry.seq > expectSeq ? 'gap' : 'reordered',
          fromSeq: entry.seq,
          detail: `expected seq ${expectSeq}, found ${entry.seq}`
        })
        expectSeq = entry.seq
      }
      const recomputed = this.entryMac(entry.seq, entry.ts, JSON.stringify(entry.body), lastMac)
      if (!constantTimeEqual(fromHex(recomputed), fromHex(entry.mac))) {
        findings.push({
          kind: 'mac-mismatch',
          fromSeq: entry.seq,
          detail: 'entry MAC does not match its content'
        })
      }
      lastMac = fromHex(entry.mac)
      expectSeq += 1
    }
    let previousSealToSeq = 0
    for (const seal of this.#seals) {
      const verifyRecord: Omit<SealRecord, 'signature'> = {
        stream: seal.stream,
        fromSeq: seal.fromSeq,
        toSeq: seal.toSeq,
        headMac: seal.headMac,
        sealedAt: seal.sealedAt
      }
      let sigOk = false
      try {
        sigOk = edVerify(
          null,
          canonicalSeal(verifyRecord),
          ed25519PublicFromRaw(this.#keys.verifyingKeyRaw()),
          Buffer.from(seal.signature, 'base64url')
        )
      } catch {
        sigOk = false
      }
      if (!sigOk) {
        findings.push({ kind: 'bad-seal', fromSeq: seal.fromSeq, detail: 'segment signature invalid' })
      }
      if (seal.stream !== this.#stream) {
        findings.push({
          kind: 'bad-seal',
          fromSeq: seal.fromSeq,
          detail: `segment is for stream "${seal.stream}", not "${this.#stream}"`
        })
      }
      // Segments must tile the chain: first starts at 1, each starts where the
      // previous ended. A deleted or reordered seal leaves a hole here.
      if (seal.fromSeq !== previousSealToSeq + 1 || seal.toSeq < seal.fromSeq) {
        findings.push({
          kind: 'bad-seal',
          fromSeq: seal.fromSeq,
          detail: `segment range ${seal.fromSeq}..${seal.toSeq} is not contiguous after ${previousSealToSeq}`
        })
      }
      // The signed head MAC must be the MAC of the entry the segment claims
      // to end at - otherwise the signature authenticates nothing on the chain.
      const sealedEntry = this.#entries[seal.toSeq - 1]
      if (!sealedEntry || sealedEntry.seq !== seal.toSeq || sealedEntry.mac !== seal.headMac) {
        findings.push({
          kind: 'bad-seal',
          fromSeq: seal.fromSeq,
          detail: `segment head MAC does not match the chain entry at seq ${seal.toSeq}`
        })
      }
      previousSealToSeq = seal.toSeq
    }
    // The anchor head (truncation floor) was attacker-editable metadata: it
    // must carry a signature over the head and the last sealed segment, so
    // lowering it or deleting trailing seals is detected.
    const anchor = this.#anchor
    if (anchor !== null) {
      const anchorLastSealTo = anchor.seals[anchor.seals.length - 1]?.toSeq ?? 0
      const signedHead = { stream: anchor.stream, headSeq: anchor.headSeq, lastSealToSeq: anchorLastSealTo }
      let headOk = false
      if (typeof anchor.headSignature === 'string') {
        try {
          headOk = edVerify(
            null,
            canonicalAnchorHead(signedHead),
            ed25519PublicFromRaw(this.#keys.verifyingKeyRaw()),
            Buffer.from(anchor.headSignature, 'base64url')
          )
        } catch {
          headOk = false
        }
      }
      if (!headOk) {
        findings.push({
          kind: 'bad-seal',
          fromSeq: anchor.headSeq + 1,
          detail: 'anchor head is not signed by the log key'
        })
      }
    }
    const headEntry = this.#entries[this.#entries.length - 1]
    const sealedHead = this.#seals[this.#seals.length - 1]
    if (sealedHead && headEntry && sealedHead.toSeq > headEntry.seq) {
      findings.push({
        kind: 'truncated',
        fromSeq: headEntry.seq + 1,
        detail: `anchor knows seq <= ${sealedHead.toSeq} but log stops at ${headEntry.seq}`
      })
    }
    const unsealed = headEntry && sealedHead ? headEntry.seq - sealedHead.toSeq : headEntry ? headEntry.seq : 0
    if (unsealed > this.#sealEvery * 2) {
      findings.push({
        kind: 'unsealed-tail',
        fromSeq: (sealedHead?.toSeq ?? 0) + 1,
        detail: `${unsealed} entries beyond the last seal (limit ${this.#sealEvery * 2})`
      })
    }
    return {
      ok: findings.length === 0,
      entries: this.#entries.length,
      seals: this.#seals.length,
      findings,
      headSeq: this.#headSeq
    }
  }

  /** Read-only access to loaded entries (decrypted). */
  entries(): readonly LogEntry[] {
    return this.#entries
  }

  /** Read-only access to seals. */
  seals(): readonly SealRecord[] {
    return this.#seals
  }

  // -- internals ------------------------------------------------------------

  private entryMac(seq: number, ts: string, canonicalBody: string, prevMac: Uint8Array): string {
    const key = this.#keys.chainKeyFor(this.#stream)
    return toHex(
      createHmac('sha256', Buffer.from(key))
        .update(concat(u64le(seq), utf8(ts), utf8(this.#stream), utf8(canonicalBody), prevMac))
        .digest()
    )
  }

  private async loadAndVerify(): Promise<VerifyReport> {
    const rows = await this.readRows()
    const anchor = await this.readAnchor()
    this.#anchor = anchor
    this.#entries = []
    this.#seals = anchor?.seals ?? []
    this.#headSeq = 0
    this.#lastMac = utf8('selfimpulse/tamper/genesis')
    for (const row of rows) {
      let plain: Uint8Array
      try {
        plain = await this.#keys.decryptBody(this.#stream, Buffer.from(row.body, 'base64url'))
      } catch (cause) {
        throw new SelfImpulseError('CIPHERCORE_AUTH', `TamperLog: entry ${row.seq} body failed decryption`, { cause })
      }
      let body: Record<string, unknown>
      try {
        body = JSON.parse(new TextDecoder().decode(plain)) as Record<string, unknown>
      } catch (cause) {
        throw new SelfImpulseError('CIPHERCORE_STATE', `TamperLog: entry ${row.seq} body is not JSON`, { cause })
      }
      const entry: LogEntry = { seq: row.seq, ts: row.ts, stream: row.stream, body, mac: row.mac }
      this.#entries.push(entry)
      this.#headSeq = row.seq
      this.#lastMac = fromHex(row.mac)
    }
    if (anchor && anchor.headSeq > this.#headSeq) {
      // Truncation detected before any deeper verification.
      const report = this.verifyInMemory()
      report.findings.push({
        kind: 'truncated',
        fromSeq: this.#headSeq + 1,
        detail: `anchor head ${anchor.headSeq} > log head ${this.#headSeq}`
      })
      report.ok = false
      return report
    }
    return this.verifyInMemory()
  }

  private entriesPath(): string {
    return join(this.#dir, `${this.#stream.replace(/\//g, '__')}.jsonl`)
  }

  private anchorPath(): string {
    return join(this.#dir, `${this.#stream.replace(/\//g, '__')}.anchor.json`)
  }

  private async appendRow(row: EntryFileRow): Promise<void> {
    const line = JSON.stringify(row) + '\n'
    const path = this.entriesPath()
    const handle = await open(path, 'a')
    try {
      await handle.writeFile(line, 'utf-8')
      // fsync for durability of the append.
      await handle.sync()
    } finally {
      await handle.close()
    }
  }

  private async readRows(): Promise<EntryFileRow[]> {
    let text: string
    try {
      text = await readFile(this.entriesPath(), 'utf-8')
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return []
      throw new SelfImpulseError('CIPHERCORE_STATE', 'TamperLog: cannot read entries', { cause })
    }
    const out: EntryFileRow[] = []
    for (const line of text.split('\n')) {
      if (line.trim().length === 0) continue
      const row = JSON.parse(line) as EntryFileRow
      if (
        !Number.isInteger(row.seq) ||
        typeof row.ts !== 'string' ||
        typeof row.mac !== 'string' ||
        typeof row.body !== 'string'
      ) {
        throw new SelfImpulseError('CIPHERCORE_STATE', `TamperLog: corrupt row near seq ${String(row.seq)}`)
      }
      out.push(row)
    }
    return out
  }

  private async readAnchor(): Promise<AnchorFile | null> {
    try {
      const text = await readFile(this.anchorPath(), 'utf-8')
      const anchor = JSON.parse(text) as AnchorFile
      if (anchor.version !== ANCHOR_VERSION || !Array.isArray(anchor.seals)) {
        throw new SelfImpulseError('CIPHERCORE_STATE', 'TamperLog: anchor corrupt')
      }
      return anchor
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return null
      throw cause
    }
  }

  private async persistAnchor(): Promise<void> {
    const anchor: AnchorFile = {
      version: ANCHOR_VERSION,
      stream: this.#stream,
      seals: this.#seals,
      headSeq: this.#headSeq
    }
    const headSignature = edSign(
      null,
      canonicalAnchorHead({
        stream: anchor.stream,
        headSeq: anchor.headSeq,
        lastSealToSeq: anchor.seals[anchor.seals.length - 1]?.toSeq ?? 0
      }),
      this.#keys.signingKey()
    ).toString('base64url')
    const signed: AnchorFile = { ...anchor, headSignature }
    const tmp = `${this.anchorPath()}.tmp`
    await writeFile(tmp, JSON.stringify(signed, null, 2), { mode: 0o600 })
    await rename(tmp, this.anchorPath())
    this.#anchor = signed
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(fn, fn)
    this.#queue = next.catch(() => undefined)
    return next
  }
}

/** Canonical byte form of a seal record (minus signature) for signing. */
export function canonicalSeal(record: Omit<SealRecord, 'signature'>): Buffer {
  return Buffer.from(
    concat(
      utf8(record.stream),
      u64le(record.fromSeq),
      u64le(record.toSeq),
      utf8(record.headMac),
      utf8(record.sealedAt)
    )
  )
}

/**
 * Canonical byte form of the anchor head for signing: the stream, the
 * truncation floor and the last sealed segment. Signing the last segment
 * too means deleting trailing seals cannot be hidden by lowering headSeq.
 */
export function canonicalAnchorHead(head: {
  stream: string
  headSeq: number
  lastSealToSeq: number
}): Buffer {
  return Buffer.from(
    concat(utf8('selfimpulse/tamper/anchor-head/1'), utf8(head.stream), u64le(head.headSeq), u64le(head.lastSealToSeq))
  )
}

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

/** Build an SPKI KeyObject from a raw 32-byte Ed25519 public key. */
export function ed25519PublicFromRaw(raw: Uint8Array): KeyObject {
  if (raw.length !== 32) {
    throw new SelfImpulseError('INVALID_INPUT', `tamper: raw Ed25519 public key must be 32 bytes, got ${raw.length}`)
  }
  // Raw Ed25519 public key → SPKI: 12-byte fixed prefix + key bytes.
  const spki = concat(
    Uint8Array.from([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00]),
    raw
  )
  return createPublicKey({ key: Buffer.from(spki), format: 'der', type: 'spki' })
}

/**
 * Development/test key source: keys held in memory and never persisted.
 * Production wires the ciphercore key hierarchy behind the same seam.
 */
function ed25519Pair(): { privateKey: KeyObject; publicKey: KeyObject } {
  const pair = generateKeyPairSync('ed25519')
  return { privateKey: pair.privateKey, publicKey: pair.publicKey }
}

export class InMemoryAuditKeys implements AuditKeySource {
  readonly #chainKeys = new Map<string, Uint8Array>()
  readonly #signPair: ReturnType<typeof ed25519Pair>

  constructor() {
    this.#signPair = ed25519Pair()
  }

  chainKeyFor(stream: string): Uint8Array {
    let key = this.#chainKeys.get(stream)
    if (!key) {
      key = Buffer.from(createHmac('sha256', 'selfimpulse-test').update(stream).digest())
      this.#chainKeys.set(stream, key)
    }
    return key
  }

  signingKey(): KeyObject {
    return this.#signPair.privateKey
  }

  verifyingKeyRaw(): Uint8Array {
    return rawFromJwk(this.#signPair.publicKey)
  }

  async encryptBody(_stream: string, plain: Uint8Array): Promise<Uint8Array> {
    return plain
  }

  async decryptBody(_stream: string, wire: Uint8Array): Promise<Uint8Array> {
    return wire
  }
}

function rawFromJwk(publicKey: KeyObject): Uint8Array {
  const jwk = publicKey.export({ format: 'jwk' }) as { x?: string }
  if (typeof jwk.x !== 'string') {
    throw new SelfImpulseError('CIPHERCORE_STATE', 'tamper: public key has no JWK x')
  }
  return new Uint8Array(Buffer.from(jwk.x, 'base64url'))
}

/** HMAC digest helper exposed for tests and posture checks. */
export function chainDigest(chainKey: Uint8Array, ...parts: ReadonlyArray<Uint8Array>): Uint8Array {
  const mac = createHmac('sha256', Buffer.from(chainKey))
  for (const part of parts) mac.update(part)
  return new Uint8Array(mac.digest())
}

export { toHex as macToHex, u32le as seqU32le, SEQ_WIDTH, MAC_BYTES }
