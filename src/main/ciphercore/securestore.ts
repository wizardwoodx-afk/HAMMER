/**
 * SelfImpulse — encrypted persistence adapters (ciphercore).
 *
 * The storage layer (`@main/storage`) defines the durable primitives:
 * `AtomicJsonFile`, `EventStore` (JSONL), `SearchIndex`. This module
 * provides encrypted equivalents with the same operational shape, so
 * call sites can swap them in without changing their error handling:
 *
 * - {@link EncryptedJsonFile} — an `AtomicJsonFile`-shaped document whose
 *   on-disk form is a ciphercore envelope. The plaintext never touches
 *   disk; the file holds `{v, aead, kid, box}` and nothing else.
 * - {@link EncryptedEventLog} — a per-stream JSONL log where each line's
 *   body is sealed under the audit domain. Event *metadata* (seq, ts,
 *   kind) stays readable for fast tail scans; the body is ciphertext.
 * - {@link BlindIndex} — a searchable index over encrypted values: an
 *   HMAC of the normalized query term under a `dlp`-domain key. Two
 *   workspaces cannot cross-search each other; the index reveals only
 *   equality, not content.
 *
 * Together with `filesafe.ts` this closes the "data does not leave, and
 * data at rest is ciphertext" promise for every persistence class in the
 * app: documents, event streams, search, files.
 *
 * Public surface: `EncryptedJsonFile`, `EncryptedEventLog`,
 * `EncryptedEventRow`, `BlindIndex`, `normalizeIndexTerm`,
 * `SECURE_STORE_VERSION`.
 */

import { mkdir, readFile, rename, writeFile, open, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { createHmac } from 'node:crypto'
import { SelfImpulseError } from '@shared/sovereign'
import { concat, toB64Url, utf8 } from './bytes'
import { open as aeadOpen, seal as aeadSeal } from './aead'
import type { Envelope } from './hierarchy'

/** Envelope document version. */
export const SECURE_STORE_VERSION = 2

/** Key resolution seam (backed by the ciphercore KeyManager). */
export interface EnvelopeKeySource {
  seal(domain: 'workspace' | 'vault' | 'audit' | 'channel' | 'files' | 'dlp' | 'surrogate', scope: string, plaintext: Uint8Array, aad: Uint8Array): Promise<Envelope>
  open(envelope: Envelope, aad: Uint8Array): Promise<Uint8Array>
}

/** Wire form of an encrypted document. */
export interface EncryptedDocument {
  v: number
  kind: 'json'
  envelope: WireEnvelope
}

export interface WireEnvelope {
  v: number
  aead: string
  kid: string
  /** base64url `nonce ‖ ct ‖ tag`. */
  box: string
  aadVersion: number
}

/** Encode an envelope for JSON persistence. */
export function envelopeToWire(envelope: Envelope): WireEnvelope {
  return {
    v: envelope.v,
    aead: envelope.aead,
    kid: envelope.kid,
    box: toB64Url(envelope.box),
    aadVersion: envelope.aadVersion
  }
}

/** Decode a persisted envelope. */
export function wireToEnvelope(wire: WireEnvelope): Envelope {
  if (wire?.v !== 2 || typeof wire.kid !== 'string' || typeof wire.box !== 'string') {
    throw new SelfImpulseError('CIPHERCORE_FRAMING', 'securestore: envelope wire corrupt')
  }
  const boxBytes = Buffer.from(wire.box, 'base64url')
  return {
    v: wire.v,
    aead: wire.aead as Envelope['aead'],
    kid: wire.kid,
    box: new Uint8Array(boxBytes),
    aadVersion: wire.aadVersion
  }
}

/**
 * Encrypted JSON document. Same contract as `AtomicJsonFile`: read,
 * write (atomic temp+rename), `update(fn)` read-modify-write — but the
 * bytes on disk are always a sealed envelope.
 */
export class EncryptedJsonFile<T> {
  readonly #path: string
  readonly #keys: EnvelopeKeySource
  readonly #scope: string
  /**
   * Serializes writes and read-modify-write updates. `update()` used to await
   * `read()` and then `write()` with no lock, so two concurrent updates could
   * both read the same old value and the later write silently dropped the
   * earlier one.
   */
  #queue: Promise<void> = Promise.resolve()

  constructor(opts: { path: string; keys: EnvelopeKeySource; scope: string }) {
    if (typeof opts?.path !== 'string' || opts.path.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'securestore: path required')
    }
    if (!opts?.keys || typeof opts.keys.seal !== 'function') {
      throw new SelfImpulseError('INVALID_INPUT', 'securestore: key source required')
    }
    if (typeof opts.scope !== 'string' || opts.scope.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'securestore: scope required')
    }
    this.#path = opts.path
    this.#keys = opts.keys
    this.#scope = opts.scope
  }

  /** Read + decrypt + parse. Returns null when the file does not exist. */
  async read(): Promise<T | null> {
    let text: string
    try {
      text = await readFile(this.#path, 'utf-8')
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return null
      throw new SelfImpulseError('CIPHERCORE_STATE', `securestore: cannot read ${this.#path}`, { cause })
    }
    let doc: EncryptedDocument
    try {
      doc = JSON.parse(text) as EncryptedDocument
    } catch (cause) {
      throw new SelfImpulseError('CIPHERCORE_STATE', 'securestore: document is not JSON', { cause })
    }
    if (doc?.v !== SECURE_STORE_VERSION || doc.kind !== 'json' || !doc.envelope) {
      throw new SelfImpulseError('CIPHERCORE_FRAMING', 'securestore: unknown document shape')
    }
    const plain = await this.#keys.open(wireToEnvelope(doc.envelope), this.aad())
    return JSON.parse(new TextDecoder().decode(plain)) as T
  }

  /** Serialize + seal + write atomically (0600). */
  async write(value: T): Promise<void> {
    return this.enqueue(() => this.writeNow(value))
  }

  private async writeNow(value: T): Promise<void> {
    const canonical = JSON.stringify(value, null, 2)
    const envelope = await this.#keys.seal(
      'workspace',
      this.#scope,
      utf8(canonical),
      this.aad()
    )
    const doc: EncryptedDocument = { v: SECURE_STORE_VERSION, kind: 'json', envelope: envelopeToWire(envelope) }
    const tmp = `${this.#path}.tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    await mkdir(dirname(this.#path), { recursive: true })
    await writeFile(tmp, JSON.stringify(doc), { mode: 0o600 })
    await rename(tmp, this.#path)
  }

  /** Atomic read-modify-write. Returns the new value. */
  async update(fn: (current: T | null) => T): Promise<T> {
    return this.enqueue(async () => {
      const current = await this.read()
      const next = fn(current)
      await this.writeNow(next)
      return next
    })
  }

  /** One promise chain per file: concurrent writes and updates apply in call order. */
  private enqueue<R>(fn: () => Promise<R>): Promise<R> {
    const next = this.#queue.then(fn, fn)
    this.#queue = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  /** AAD binding: stable scope + path. */
  private aad(): Uint8Array {
    return utf8(`securestore:${this.#scope}:${this.#path}`)
  }
}

/** One row of the encrypted event log (metadata plaintext, body sealed). */
export interface EncryptedEventRow {
  seq: number
  at: string
  kind: string
  envelope: WireEnvelope
}

/**
 * Append-only encrypted event log. Mirrors `EventStore`'s JSONL shape so
 * the recovery tooling can tail either: `seq ‖ at ‖ kind` stay plaintext
 * (fast tailing, corruption quarantine by line), the body is an envelope.
 */
export class EncryptedEventLog {
  readonly #path: string
  readonly #keys: EnvelopeKeySource
  readonly #scope: string
  #seq = 0

  constructor(opts: { path: string; keys: EnvelopeKeySource; scope: string }) {
    if (typeof opts?.path !== 'string' || opts.path.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'securestore: path required')
    }
    if (!opts?.keys || typeof opts.keys.seal !== 'function') {
      throw new SelfImpulseError('INVALID_INPUT', 'securestore: key source required')
    }
    if (typeof opts.scope !== 'string' || opts.scope.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'securestore: scope required')
    }
    this.#path = opts.path
    this.#keys = opts.keys
    this.#scope = opts.scope
  }

  /** Scan the log to restore the sequence counter. */
  async load(): Promise<{ count: number; headSeq: number }> {
    const rows = await this.readAll()
    this.#seq = rows.length > 0 ? rows[rows.length - 1]!.seq : 0
    return { count: rows.length, headSeq: this.#seq }
  }

  /** Append one event body (JSON). Durable (fsync) before return. */
  async append(kind: string, body: Record<string, unknown>, at?: string): Promise<EncryptedEventRow> {
    if (typeof kind !== 'string' || kind.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'securestore: kind required')
    }
    const canonical = JSON.stringify(body)
    if (canonical === undefined) {
      throw new SelfImpulseError('INVALID_INPUT', 'securestore: body not JSON')
    }
    const seq = this.#seq + 1
    const envelope = await this.#keys.seal('audit', this.#scope, utf8(canonical), this.aad(seq, kind))
    const row: EncryptedEventRow = {
      seq,
      at: at ?? new Date().toISOString(),
      kind,
      envelope: envelopeToWire(envelope)
    }
    const handle = await open(this.#path, 'a')
    try {
      await handle.writeFile(JSON.stringify(row) + '\n', 'utf-8')
      await handle.sync()
    } finally {
      await handle.close()
    }
    this.#seq = seq
    return row
  }

  /** Read all rows; throws `STORAGE_CORRUPT` on malformed lines. */
  async readAll(): Promise<Array<EncryptedEventRow & { body: Record<string, unknown> }>> {
    let text: string
    try {
      text = await readFile(this.#path, 'utf-8')
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return []
      throw new SelfImpulseError('CIPHERCORE_STATE', 'securestore: cannot read log', { cause })
    }
    const out: Array<EncryptedEventRow & { body: Record<string, unknown> }> = []
    for (const line of text.split('\n')) {
      if (line.trim().length === 0) continue
      const row = JSON.parse(line) as EncryptedEventRow
      if (!Number.isInteger(row.seq) || typeof row.kind !== 'string' || !row.envelope) {
        throw new SelfImpulseError('STORAGE_CORRUPT', 'securestore: malformed log row')
      }
      const plain = await this.#keys.open(wireToEnvelope(row.envelope), this.aad(row.seq, row.kind))
      out.push({ ...row, body: JSON.parse(new TextDecoder().decode(plain)) as Record<string, unknown> })
    }
    return out
  }

  /** The log file path (for compaction and rotation tooling). */
  get path(): string {
    return this.#path
  }

  private aad(seq: number, kind: string): Uint8Array {
    return utf8(`securestore-log:${this.#scope}:${seq}:${kind}`)
  }
}

/**
 * Blind index: HMAC-based equality search over encrypted values. The
 * index file holds digests only; searching requires the index key, which
 * derives from the workspace's `dlp` domain.
 */
export class BlindIndex {
  readonly #keys: { blindIndexKey(): Uint8Array }
  readonly #path: string
  #map = new Map<string, string>()

  constructor(opts: { path: string; keys: { blindIndexKey(): Uint8Array } }) {
    if (typeof opts?.path !== 'string' || opts.path.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'blindindex: path required')
    }
    if (!opts?.keys || typeof opts.keys.blindIndexKey !== 'function') {
      throw new SelfImpulseError('INVALID_INPUT', 'blindindex: key source required')
    }
    this.#path = opts.path
    this.#keys = opts.keys
  }

  /** Load the persisted digest map. */
  async load(): Promise<number> {
    try {
      const text = await readFile(this.#path, 'utf-8')
      const parsed = JSON.parse(text) as Record<string, string>
      this.#map = new Map(Object.entries(parsed))
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException).code
      if (code !== 'ENOENT') {
        throw new SelfImpulseError('CIPHERCORE_STATE', 'blindindex: cannot load', { cause })
      }
      this.#map = new Map()
    }
    return this.#map.size
  }

  /** Digest a normalized term under the workspace key. */
  digest(term: string): string {
    const normalized = normalizeIndexTerm(term)
    return createHmac('sha256', Buffer.from(this.#keys.blindIndexKey()))
      .update(utf8('blindindex/v1'))
      .update(utf8(normalized))
      .digest('base64url')
  }

  /** Index a term under an id. */
  async put(id: string, term: string): Promise<void> {
    assertId(id)
    this.#map.set(id, this.digest(term))
    await this.persist()
  }

  /** Find all ids whose indexed term equals the query term. */
  search(term: string): string[] {
    const want = this.digest(term)
    const out: string[] = []
    for (const [id, digest] of this.#map) {
      if (digest === want) out.push(id)
    }
    return out
  }

  /** Drop an id (used by erasure flows). */
  async remove(id: string): Promise<boolean> {
    assertId(id)
    const had = this.#map.delete(id)
    if (had) await this.persist()
    return had
  }

  /** Number of indexed entries. */
  get size(): number {
    return this.#map.size
  }

  private async persist(): Promise<void> {
    const tmp = `${this.#path}.tmp`
    await mkdir(dirname(this.#path), { recursive: true })
    await writeFile(tmp, JSON.stringify(Object.fromEntries(this.#map)), { mode: 0o600 })
    await rename(tmp, this.#path)
  }
}

/**
 * Case-fold, NFKD-normalize and trim an index term. Normalization must
 * stay stable forever: a term indexed today must digest identically a
 * year from now, so version bumps go into the HMAC label, never into
 * changes here without a re-index migration.
 */
export function normalizeIndexTerm(term: string): string {
  if (typeof term !== 'string') {
    throw new SelfImpulseError('INVALID_INPUT', 'blindindex: term must be a string')
  }
  return term.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase()
}

function assertId(id: string): void {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(id)) {
    throw new SelfImpulseError('INVALID_INPUT', 'blindindex: id must match the id pattern')
  }
}

/** Exported for tests: deterministic file-stat helper. */
export async function fileSize(path: string): Promise<number> {
  const st = await stat(path)
  return st.size
}

/** Exported for tests and migration tooling. */
export function blindIndexTestKey(seed: Uint8Array): { blindIndexKey(): Uint8Array } {
  return {
    blindIndexKey: () => createHmac('sha256', Buffer.from(concat(seed, utf8('test-blindex')))).digest()
  }
}

/** Exported: join helper for tests. */
export const pathJoin = join
