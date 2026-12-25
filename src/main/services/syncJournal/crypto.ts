/**
 * Sealed storage for the sync journal: key separation and authenticated
 * encryption on top of ciphercore.
 *
 * No primitive is implemented here. The AEAD is ciphercore's `sealAead` /
 * `openAead` (AES-256-GCM), key separation is ciphercore's HKDF, and the
 * persisted box form is ciphercore's `nonce ‖ ciphertext ‖ tag` serialization.
 * This file only decides *what a key is for* and *what a box is bound to*:
 *
 * - one 32-byte master key arrives through {@link SyncJournalKeySource}
 *   (a vault-resolved secret in production, a fixed key in tests);
 * - every purpose (journal entries, compaction ledger, device cursors, merge
 *   state, exchange messages) derives its own subkey with a distinct HKDF
 *   info label, so one leaked subkey reveals nothing about its siblings;
 * - every box is bound to its context through the AAD: a journal line to
 *   `(stream, seq)`, a sealed document to `(purpose, scope)`, an exchange
 *   message to `(kind, sender, seq)`. Moving a valid box to another context
 *   fails authentication instead of decrypting.
 *
 * {@link SealedJsonFile} composes ciphercore's AEAD with the app's atomic
 * writer (`../atomic`: fsync before rename). The fsync is the reason this
 * wrapper exists rather than ciphercore's own encrypted JSON adapter: cursor
 * and merge-state writes must survive a crash, and ciphercore's adapter is
 * optimized for the general document case, not the durability barrier.
 */
import { promises as fs } from 'node:fs'
import { canonicalJson } from '@shared/contracts'
import {
  domainHash256,
  fromB64Url,
  hkdfSha256,
  openAead,
  parseSealedBox,
  randomBytes,
  sealAead,
  serializeSealedBox,
  toB64Url,
  toHex,
  utf8
} from '../../ciphercore'
import { atomicWriteFile } from '../../atomic'
import { SyncJournalError } from './errors'

/** 32-byte AEAD keys, everywhere. */
const KEY_BYTES = 32
/** 96-bit GCM nonces: ciphercore draws them from the platform CSPRNG. */
const NONCE_BYTES = 12
/** Purpose-stable HKDF salt: changing it is a new key schedule. */
const KDF_SALT = utf8('selfimpulse/sync-journal/kdf-salt/v1')
/** Version label inside every AAD: a format change is a new binding. */
const SEALED_AAD_VERSION = 'selfimpulse/sync-journal/sealed/v1'

/** The independent key purposes of this feature. */
export type SyncJournalPurpose = 'entries' | 'ledger' | 'cursors' | 'merge' | 'exchange'

/**
 * Where the journal family's master key comes from. The source may be async
 * (a locked vault resolves on first use) and is consulted lazily, never at
 * import time. `exchangeKey` is optional: when a deployment pairs devices
 * with a per-pair secret it supplies one; otherwise the exchange key derives
 * symmetrically from the master key and the sorted device ids.
 */
export interface SyncJournalKeySource {
  journalKey(): Promise<Uint8Array> | Uint8Array
  exchangeKey?(peerDeviceId: string): Promise<Uint8Array> | Uint8Array
}

/** A key source over one fixed 32-byte key (tests, single-profile wiring). */
export function staticSyncJournalKeySource(key: Uint8Array): SyncJournalKeySource {
  assertKeyMaterial(key, 'static key source')
  const copy = key.slice()
  return { journalKey: () => copy.slice() }
}

function assertKeyMaterial(key: unknown, what: string): Uint8Array {
  if (!(key instanceof Uint8Array) || key.length !== KEY_BYTES) {
    throw new SyncJournalError('syncJournal/key-unavailable', `${what} must resolve a ${KEY_BYTES}-byte key`, {
      received: typeof key === 'object' && key !== null ? 'wrong-length' : typeof key
    })
  }
  return key
}

/** Derive the subkey for one purpose from the family master key. */
export function deriveSyncJournalPurposeKey(masterKey: Uint8Array, purpose: SyncJournalPurpose): Uint8Array {
  assertKeyMaterial(masterKey, 'journal master key')
  return hkdfSha256(masterKey, KDF_SALT, utf8(`selfimpulse/sync-journal/${purpose}`), KEY_BYTES)
}

/**
 * The symmetric exchange key for one device pair. The two ids are sorted so
 * both sides derive the same key without either learning it from the other.
 */
export function deriveSyncExchangeKey(masterKey: Uint8Array, deviceA: string, deviceB: string): Uint8Array {
  assertKeyMaterial(masterKey, 'journal master key')
  const [low, high] = [deviceA, deviceB].sort()
  return hkdfSha256(
    masterKey,
    KDF_SALT,
    utf8(`selfimpulse/sync-journal/exchange/${low}/${high}`),
    KEY_BYTES
  )
}

/** Resolve the exchange key for `peerDeviceId` from a key source. */
export async function resolveExchangeKey(
  source: SyncJournalKeySource,
  ownDeviceId: string,
  peerDeviceId: string
): Promise<Uint8Array> {
  if (source.exchangeKey !== undefined) {
    return assertKeyMaterial(await source.exchangeKey(peerDeviceId), 'exchange key source')
  }
  return deriveSyncExchangeKey(await source.journalKey(), ownDeviceId, peerDeviceId)
}

/** Seal bytes into the persisted text form (`nonce ‖ ct ‖ tag`, base64url). */
export function sealBytesToText(key: Uint8Array, aad: Uint8Array, plaintext: Uint8Array): string {
  const box = sealAead('aes-256-gcm', key, randomBytes(NONCE_BYTES), plaintext, aad)
  return toB64Url(serializeSealedBox(box))
}

/**
 * Open persisted text. A malformed box is a framing failure; a box that does
 * not authenticate under this key + AAD is ciphercore's `CIPHERCORE_AUTH`.
 * Callers decide whether that is a corrupt line (journal) or fatal (sidecar).
 */
export function openBytesFromText(key: Uint8Array, aad: Uint8Array, text: string): Uint8Array {
  const box = parseSealedBox('aes-256-gcm', fromB64Url(text))
  return openAead(box, key, aad)
}

/** Hex sha256 chain link over a previous digest and a canonical value. */
export function chainDigest(domain: string, previous: string, value: unknown): string {
  return toHex(domainHash256(domain, utf8(previous), utf8(canonicalJson(value))))
}

/* ── Sealed JSON documents ──────────────────────────────────────────────── */

interface SealedDocument {
  v: 1
  box: string
}

function isSealedDocument(value: unknown): value is SealedDocument {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return record['v'] === 1 && typeof record['box'] === 'string' && record['box'].length > 0
}

export interface SealedJsonFileOptions<T> {
  /** Absolute file path (the caller composes it under its data root). */
  path: string
  keySource: SyncJournalKeySource
  purpose: SyncJournalPurpose
  /** Logical name bound into the AAD (e.g. `device-cursors`). */
  scope: string
  /** Structural guard: a decoded document that fails it is refused, never guessed into shape. */
  isValid: (value: unknown) => value is T
}

/**
 * One encrypted JSON document with atomic, fsynced writes and serialized
 * read-modify-write operations. A missing file reads as `null`; an existing
 * file that cannot be opened, parsed or validated raises
 * `syncJournal/sealed-store-corrupt` and is left byte-for-byte untouched.
 */
export class SealedJsonFile<T> {
  private readonly options: SealedJsonFileOptions<T>
  private queue: Promise<unknown> = Promise.resolve()

  constructor(options: SealedJsonFileOptions<T>) {
    this.options = options
  }

  get path(): string {
    return this.options.path
  }

  private aad(): Uint8Array {
    return utf8(`${SEALED_AAD_VERSION}:${this.options.purpose}:${this.options.scope}:${this.options.path}`)
  }

  private async key(): Promise<Uint8Array> {
    return deriveSyncJournalPurposeKey(await this.options.keySource.journalKey(), this.options.purpose)
  }

  /** Read + decrypt + validate. `null` when the file does not exist. */
  async read(): Promise<T | null> {
    let text: string
    try {
      text = await fs.readFile(this.options.path, 'utf8')
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw new SyncJournalError('syncJournal/sealed-store-corrupt', `cannot read ${this.options.scope}`, {
        scope: this.options.scope
      }, cause)
    }
    let document: unknown
    try {
      document = JSON.parse(text)
    } catch (cause) {
      throw new SyncJournalError('syncJournal/sealed-store-corrupt', `${this.options.scope} is not JSON`, {
        scope: this.options.scope
      }, cause)
    }
    if (!isSealedDocument(document)) {
      throw new SyncJournalError('syncJournal/sealed-store-corrupt', `${this.options.scope} has an unknown document shape`, {
        scope: this.options.scope
      })
    }
    let plain: Uint8Array
    try {
      plain = openBytesFromText(await this.key(), this.aad(), document.box)
    } catch (cause) {
      throw new SyncJournalError('syncJournal/sealed-store-corrupt', `${this.options.scope} failed authentication`, {
        scope: this.options.scope
      }, cause)
    }
    let value: unknown
    try {
      value = JSON.parse(new TextDecoder().decode(plain))
    } catch (cause) {
      throw new SyncJournalError('syncJournal/sealed-store-corrupt', `${this.options.scope} decrypted to non-JSON`, {
        scope: this.options.scope
      }, cause)
    }
    if (!this.options.isValid(value)) {
      throw new SyncJournalError('syncJournal/sealed-store-corrupt', `${this.options.scope} failed its structural guard`, {
        scope: this.options.scope
      })
    }
    return value
  }

  /** Serialize + seal + atomic write. */
  async write(value: T): Promise<void> {
    if (!this.options.isValid(value)) {
      throw new SyncJournalError('syncJournal/sealed-store-corrupt', `${this.options.scope} refused an invalid document`, {
        scope: this.options.scope
      })
    }
    const box = sealBytesToText(await this.key(), this.aad(), utf8(JSON.stringify(value)))
    const document: SealedDocument = { v: 1, box }
    await atomicWriteFile(this.options.path, JSON.stringify(document))
  }

  /** Serialized read-modify-write. The change runs against the current value (or null). */
  async update(change: (current: T | null) => T): Promise<T> {
    return this.enqueue(async () => {
      const current = await this.read()
      const next = change(current)
      await this.write(next)
      return next
    })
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
