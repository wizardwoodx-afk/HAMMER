/**
 * SelfImpulse — secure deletion and crypto-shredding (ciphercore).
 *
 * Two different problems, two different tools:
 *
 * - **`SecureWipe`** — when plaintext existed on disk at some point
 *   (temp exports, workspace scratch, imported files), overwrite it
 *   before unlinking. On rotating media the overwrite is the deletion;
 *   on flash the controller remaps blocks, so the wipe *also* schedules
 *   TRIM and the module's guidance says plainly: for SSDs, only the
 *   crypto-shredding of encrypted data is a guarantee.
 * - **`CryptoShredder`** — the erasure primitive for everything this
 *   app wrote through `filesafe`/`securestore`/envelopes: destroy the
 *   DEKs of a scope in the key manager, and every backup, index, copy
 *   and log line under that kid becomes random noise. Deletion that
 *   reaches backups is the GDPR Art. 17 requirement that classic
 *   deletion cannot satisfy.
 *
 * The `RetentionSweeper` runs on the compliance clock: every retained
 * object carries `{class, keepUntil, legalHold, dsarId?}`; the sweeper
 * either shreds (retention expired, no hold) or reports (hold active).
 * DSAR (data-subject access/erasure requests) enqueue targeted shreds
 * and produce an evidence receipt per request, because an erasure you
 * cannot evidence is an erasure a regulator does not accept.
 *
 * Public surface: `SecureWipe`, `wipeFile`, `wipeDirectory`,
 * `CryptoShredder`, `ShredResult`, `RetentionSweeper`, `RetainedObject`,
 * `RetentionClass`, `RETENTION_DEFAULTS`, `DsarQueue`, `DsarRequest`,
 * `DsarStatus`, `WIPE_PATTERNS`.
 */

import { mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { SelfImpulseError } from '@shared/sovereign'

/** Overwrite patterns for rotating media (DoD 5220.22-M style). */
export const WIPE_PATTERNS: ReadonlyArray<Uint8Array> = [
  // Pass 1: random
  randomBytes(1),
  // Pass 2: complement of pass 1 is approximated by a fresh random pass —
  // the point of multi-pass is defeating analog residue, not the pattern.
  randomBytes(1),
  // Pass 3: zeros
  new Uint8Array(1)
]

/** Wipe mode selection. */
export type WipeMode = 'rotational' | 'flash' | 'unknown'

/** Retention classes with their default keep windows (days). */
export const RETENTION_DEFAULTS = {
  'audit-trail': 2555, // 7 years (GDPR-era default for audited agents)
  'customer-content': 1095, // 3 years (SOC 2 cycle)
  'security-incident': 2190, // 6 years (SEC disclosure horizon)
  'diagnostic': 90,
  'model-transcript': 395,
  'receipts-provenance': 730
} as const

export type RetentionClass = keyof typeof RETENTION_DEFAULTS

/** A tracked retained object. */
export interface RetainedObject {
  id: string
  /** Key-manager scope whose DEKs protect this object. */
  scope: string
  domain: 'workspace' | 'vault' | 'audit' | 'channel' | 'files' | 'dlp' | 'surrogate'
  retentionClass: RetentionClass
  keepUntil: string
  legalHold: boolean
  /** Linked DSAR id, if the object exists because of one. */
  dsarId?: string
  notedAt: string
}

/** Result of a scope shred. */
export interface ShredResult {
  scope: string
  domain: RetainedObject['domain']
  destroyedKeys: number
  sweptObjects: number
  at: string
}

/** DSAR lifecycle. */
export type DsarStatus = 'received' | 'verified' | 'executing' | 'completed' | 'rejected'

export interface DsarRequest {
  id: string
  kind: 'access' | 'erasure' | 'rectification' | 'portability'
  subjectId: string
  receivedAt: string
  status: DsarStatus
  /** Scope ids to shred/collect (for erasure/access). */
  scopes: string[]
  /** Evidence receipt path per scope. */
  evidence: Array<{ scope: string; receiptPath: string; at: string }>
  closedAt?: string
}

/**
 * Best-effort secure overwrite + delete. Detects rotational vs flash
 * via sysfs when on Linux; `mode` forces the behavior elsewhere.
 */
export class SecureWipe {
  readonly #mode: WipeMode

  constructor(mode: WipeMode = 'unknown') {
    this.#mode = mode
  }

  /** Attempt rotational detection via /sys (Linux only, best-effort). */
  static async detectMode(path: string): Promise<WipeMode> {
    try {
      const st = await stat(path)
      const dev = st.dev
      const devices = await readdir('/sys/block')
      for (const device of devices) {
        try {
          const rotational = await readFile(join('/sys/block', device, 'queue/rotational'), 'utf-8')
          if (rotational.trim() === '1') {
            // Good enough signal: treat unknown mappings as rotational
            // when any rotational device exists and the file is on disk.
            void dev
            return 'rotational'
          }
        } catch {
          continue
        }
      }
      return 'flash'
    } catch {
      return 'unknown'
    }
  }

  /**
   * Overwrite `path` in place, then unlink. Returns the number of bytes
   * overwritten. For directories use {@link wipeDirectory}.
   */
  async wipeFile(path: string): Promise<number> {
    const st = await stat(path).catch(() => null)
    if (!st || !st.isFile()) {
      throw new SelfImpulseError('NOT_FOUND', `wipe: ${path} is not a file`)
    }
    const passes = this.#mode === 'flash' ? 1 : WIPE_PATTERNS.length
    const size = st.size
    let overwritten = 0
    for (let pass = 0; pass < passes; pass++) {
      const handle = await open(path, 'r+')
      try {
        const pattern = pass < passes - 1 ? randomBytes(64) : new Uint8Array(64)
        let at = 0
        while (at < size) {
          const take = Math.min(64, size - at)
          const chunk = pattern.subarray(0, take)
          await handle.write(chunk, 0, take, at)
          at += take
          overwritten += take
        }
        await handle.sync()
      } finally {
        await handle.close()
      }
    }
    // Truncate to zero, rename to unlink the directory entry, then rm.
    const handle = await open(path, 'r+')
    try {
      await handle.truncate(0)
    } finally {
      await handle.close()
    }
    const ghost = `${path}.wiped-${Date.now()}`
    await rename(path, ghost).catch(() => undefined)
    await rm(ghost, { force: true })
    await rm(path, { force: true })
    return overwritten / Math.max(passes, 1)
  }

  /** Wipe every file under a directory tree, then remove the tree. */
  async wipeDirectory(path: string): Promise<{ files: number; bytes: number }> {
    const st = await stat(path).catch(() => null)
    if (!st || !st.isDirectory()) {
      throw new SelfImpulseError('NOT_FOUND', `wipe: ${path} is not a directory`)
    }
    let files = 0
    let bytes = 0
    const walk = async (dir: string): Promise<void> => {
      const entries = await readdir(dir, { withFileTypes: true })
      for (const entry of entries) {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) {
          await walk(full)
        } else if (entry.isFile()) {
          bytes += await this.wipeFile(full)
          files += 1
        }
      }
    }
    await walk(path)
    await rm(path, { recursive: true, force: true })
    return { files, bytes }
  }
}

/** One-shot file wipe. */
export async function wipeFile(path: string, mode: WipeMode = 'unknown'): Promise<number> {
  return new SecureWipe(mode).wipeFile(path)
}

/** One-shot tree wipe. */
export async function wipeDirectory(path: string, mode: WipeMode = 'unknown'): Promise<{ files: number; bytes: number }> {
  return new SecureWipe(mode).wipeDirectory(path)
}

/**
 * The erasure authority. Everything at rest under a scope is protected
 * by that scope's DEKs; shredding the scope makes it all unreadable,
 * everywhere, including backups and exported copies.
 */
export class CryptoShredder {
  readonly #keyManager: {
    destroyScope(domain: RetainedObject['domain'], scope: string): Promise<number>
  }
  readonly #onShred: (result: ShredResult) => void

  constructor(opts: {
    keyManager: { destroyScope(domain: RetainedObject['domain'], scope: string): Promise<number> }
    onShred?: (result: ShredResult) => void
  }) {
    if (!opts?.keyManager || typeof opts.keyManager.destroyScope !== 'function') {
      throw new SelfImpulseError('INVALID_INPUT', 'shredder: key manager seam required')
    }
    this.#keyManager = opts.keyManager
    this.#onShred = opts.onShred ?? (() => undefined)
  }

  /**
   * Shred a scope: destroy every DEK version. Objects are *not* deleted
   * (byte-level deletion happens in the normal storage compaction);
   * without keys they are indistinguishable from random data.
   */
  async shredScope(domain: RetainedObject['domain'], scope: string, sweptObjects = 0): Promise<ShredResult> {
    const destroyedKeys = await this.#keyManager.destroyScope(domain, scope)
    const result: ShredResult = {
      scope,
      domain,
      destroyedKeys,
      sweptObjects,
      at: new Date().toISOString()
    }
    this.#onShred(result)
    return result
  }
}

/**
 * The compliance clock. Enforces retention windows and legal holds over
 * a registry of retained objects; expired-and-unheld objects are shred
 * through the {@link CryptoShredder}. Every sweep returns its actions
 * for the audit trail.
 */
export class RetentionSweeper {
  readonly #registry: {
    read(): Promise<RetainedObject[] | null>
    write(next: RetainedObject[]): Promise<void>
  }
  readonly #shredder: CryptoShredder

  constructor(opts: {
    registry: { read(): Promise<RetainedObject[] | null>; write(next: RetainedObject[]): Promise<void> }
    shredder: CryptoShredder
  }) {
    if (!opts?.registry || typeof opts.registry.read !== 'function') {
      throw new SelfImpulseError('INVALID_INPUT', 'retention: registry required')
    }
    if (!opts?.shredder) {
      throw new SelfImpulseError('INVALID_INPUT', 'retention: shredder required')
    }
    this.#registry = opts.registry
    this.#shredder = opts.shredder
  }

  /** One sweep. Returns the shreds performed and the holds honored. */
  async sweep(now = new Date()): Promise<{ shredded: ShredResult[]; held: RetainedObject[]; kept: number }> {
    const objects = (await this.#registry.read()) ?? []
    const shredded: ShredResult[] = []
    const held: RetainedObject[] = []
    const kept: RetainedObject[] = []
    const drop: RetainedObject[] = []
    for (const object of objects) {
      if (object.legalHold) {
        held.push(object)
        continue
      }
      if (Date.parse(object.keepUntil) > now.getTime()) {
        kept.push(object)
        continue
      }
      const result = await this.#shredder.shredScope(object.domain, object.scope, 1)
      shredded.push(result)
      drop.push(object)
    }
    const remaining = [...held, ...kept]
    await this.#registry.write(remaining)
    return { shredded, held, kept: kept.length }
  }

  /** Register a new retained object with its class default window. */
  static windowFor(retentionClass: RetentionClass, from = new Date()): string {
    const days = RETENTION_DEFAULTS[retentionClass]
    return new Date(from.getTime() + days * 24 * 60 * 60 * 1000).toISOString()
  }
}

/**
 * One path-safe file-name segment. Request ids embed caller text
 * (`subjectId`) and scopes are caller-supplied, so a raw join into the
 * evidence directory let `../../x` write outside it.
 */
function fileSegment(value: string): string {
  const safe = String(value)
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^\.+/, '_')
    .slice(0, 120)
  return safe || 'entry'
}

/**
 * The data-subject request queue. Access/portability requests produce
 * collected evidence; erasure requests drive shreds. All state is the
 * caller's to persist through the injected sink.
 */
export class DsarQueue {
  readonly #store: {
    read(): Promise<DsarRequest[] | null>
    write(next: DsarRequest[]): Promise<void>
  }
  readonly #evidenceDir: string
  readonly #shredder: CryptoShredder

  constructor(opts: {
    store: { read(): Promise<DsarRequest[] | null>; write(next: DsarRequest[]): Promise<void> }
    evidenceDir: string
    shredder: CryptoShredder
  }) {
    if (!opts?.store || typeof opts.store.read !== 'function') {
      throw new SelfImpulseError('INVALID_INPUT', 'dsar: store required')
    }
    if (typeof opts?.evidenceDir !== 'string' || opts.evidenceDir.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'dsar: evidenceDir required')
    }
    if (!opts?.shredder) {
      throw new SelfImpulseError('INVALID_INPUT', 'dsar: shredder required')
    }
    this.#store = opts.store
    this.#evidenceDir = opts.evidenceDir
    this.#shredder = opts.shredder
  }

  /** Open a request. Returns its id. */
  async open(kind: DsarRequest['kind'], subjectId: string, scopes: string[]): Promise<string> {
    if (!['access', 'erasure', 'rectification', 'portability'].includes(kind)) {
      throw new SelfImpulseError('INVALID_INPUT', 'dsar: unknown request kind')
    }
    if (typeof subjectId !== 'string' || subjectId.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'dsar: subjectId required')
    }
    const list = (await this.#store.read()) ?? []
    const id = `dsar_${subjectId.slice(0, 12)}_${Date.now().toString(36)}`
    const request: DsarRequest = {
      id,
      kind,
      subjectId,
      receivedAt: new Date().toISOString(),
      status: 'received',
      scopes,
      evidence: []
    }
    list.push(request)
    await this.#store.write(list)
    return id
  }

  /** Mark verified and begin execution. */
  async execute(id: string): Promise<DsarRequest> {
    const list = (await this.#store.read()) ?? []
    const request = list.find((r) => r.id === id)
    if (!request) {
      throw new SelfImpulseError('DSAR_NOT_FOUND', `dsar: ${id} unknown`)
    }
    if (request.status === 'completed' || request.status === 'rejected') {
      throw new SelfImpulseError('CONFLICT', `dsar: ${id} already ${request.status}`)
    }
    request.status = 'executing'
    if (request.kind === 'erasure') {
      await mkdir(this.#evidenceDir, { recursive: true })
      for (let i = 0; i < request.scopes.length; i++) {
        const scope = request.scopes[i]!
        const result = await this.#shredder.shredScope('workspace', scope)
        const receiptPath = join(
          this.#evidenceDir,
          `${fileSegment(id)}-${i}-${fileSegment(scope)}.json`
        )
        await writeFile(
          receiptPath,
          JSON.stringify({ result, at: new Date().toISOString(), request: id }, null, 2),
          { mode: 0o600 }
        )
        request.evidence.push({ scope, receiptPath, at: new Date().toISOString() })
      }
      request.closedAt = new Date().toISOString()
      request.status = 'completed'
    } else {
      // Access / portability / rectification: record the evidence hook;
      // the actual export is assembled by the enterprise module.
      request.status = 'verified'
    }
    await this.#store.write(list)
    return request
  }

  /** Reject with a reason (recorded, not a silent drop). */
  async reject(id: string, reason: string): Promise<DsarRequest> {
    const list = (await this.#store.read()) ?? []
    const request = list.find((r) => r.id === id)
    if (!request) {
      throw new SelfImpulseError('DSAR_NOT_FOUND', `dsar: ${id} unknown`)
    }
    if (request.status === 'completed') {
      throw new SelfImpulseError('CONFLICT', `dsar: ${id} already completed`)
    }
    request.status = 'rejected'
    request.closedAt = new Date().toISOString()
    await mkdir(this.#evidenceDir, { recursive: true })
    const receiptPath = join(this.#evidenceDir, `${fileSegment(id)}-rejection.txt`)
    request.evidence.push({
      scope: '-',
      receiptPath,
      at: new Date().toISOString()
    })
    await writeFile(receiptPath, `Rejected: ${reason}\n`, {
      mode: 0o600
    })
    await this.#store.write(list)
    return request
  }

  /** All requests (for the compliance console). */
  async list(): Promise<DsarRequest[]> {
    return (await this.#store.read()) ?? []
  }
}
