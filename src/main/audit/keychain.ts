/**
 * The audit signing key, held the way this app holds every other secret
 * (see sealSecret/openSecret in store.ts): a random secret sealed with
 * Electron's safeStorage and persisted under userData, from which the Ed25519
 * signing seed is derived (chain.ts `deriveSigningSeed`).
 *
 * SETTINGS AND AUDIT BOTH FAIL CLOSED WHEN THE KEYCHAIN IS UNAVAILABLE.
 * The audit log must never be produced unsigned, so there is no plaintext
 * fallback here — when the key cannot be opened we refuse and say so, rather
 * than emit a file whose signature would prove nothing.
 *
 * AND IT NEVER ROTATES SILENTLY. A stored key that cannot be decrypted is
 * evidence of a keychain problem, not an invitation to mint a replacement: a
 * second key would leave every line already signed under the first one
 * unverifiable, which is worse than no new line at all, because the file would
 * still look like an intact trail. So an unreadable/undecryptable stored key
 * throws and names itself, and only a genuinely absent key file is created.
 */
import { safeStorage } from 'electron'
import { randomBytes } from 'node:crypto'
import { promises as fs, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { getPaths } from '../paths'
import { atomicWriteFile, atomicWriteFileSync } from '../atomic'
import { deriveSigningSeed } from './chain'
import { auditIdentityFromSeed, type AuditIdentity } from './identity'
import { generateMlDsa65KeyPair, isMlDsa65PrivateKey, pqStatus } from '../security/postQuantum'

const SEAL_KEY_FILE = 'audit-seal-key.json'

/* The shape of Electron's safeStorage that this module actually uses. Typed
 * loosely because a headless (non-Electron) process resolves `electron` to a
 * path string and leaves this undefined — and an absent keychain is exactly
 * the case the refusal messages are written for. */
interface KeychainStorage {
  isEncryptionAvailable(): boolean
  encryptString(plain: string): Buffer
  decryptString(encrypted: Buffer): string
}

const storage = safeStorage as unknown as KeychainStorage | undefined

function keychainUsable(): boolean {
  try {
    return storage?.isEncryptionAvailable() === true
  } catch {
    return false
  }
}

/* One in-flight load per process: two exports racing on first run must not
 * each mint a key and leave the earlier export unverifiable. A rejected load
 * is dropped from the cache so a later attempt can succeed once the keychain
 * comes back — nothing was minted, so no evidence can be stranded by retrying. */
let cached: Promise<AuditIdentity> | null = null

function seal(secret: string): string {
  if (!storage) throw new Error('the operating system keychain is unavailable')
  return `enc:${storage.encryptString(secret).toString('base64')}`
}

function open(sealed: unknown): string | undefined {
  if (typeof sealed !== 'string' || !sealed.startsWith('enc:')) return undefined
  try {
    return storage?.decryptString(Buffer.from(sealed.slice(4), 'base64'))
  } catch {
    return undefined
  }
}

/* ── Post-quantum half ───────────────────────────────────────────────────────
 * The seal record grows an optional sibling field, `pqPrivateKey`: an
 * ML-DSA-65 private key (PKCS#8 DER hex), sealed exactly like the Ed25519
 * secret beside it. New signatures then dual-sign (Ed25519 + ML-DSA-65).
 * Migration is additive and one-way-safe: a legacy record gains the field
 * on first load after this change; the Ed25519 secret field is rewritten
 * verbatim, so prior evidence stays verifiable under both halves. A PQ
 * field that cannot be opened degrades to Ed25519-only signing with a
 * warning — never a silent re-mint, never a refusal that strands the
 * classical anchor. Runtimes without ML-DSA simply never write the field. */

function openPqPrivateKey(encoded: unknown): string | undefined {
  const opened = open(encoded)
  return isMlDsa65PrivateKey(opened) ? opened : undefined
}

function mintPqPrivateKeyHex(): string | undefined {
  if (!pqStatus().enabled) return undefined
  try {
    return generateMlDsa65KeyPair().privateKeyHex
  } catch {
    return undefined
  }
}

function sealRecord(secret: string, pqPrivateKeyHex?: string): string {
  const record: { secret: string; pqPrivateKey?: string } = { secret: seal(secret) }
  if (pqPrivateKeyHex) record.pqPrivateKey = seal(pqPrivateKeyHex)
  return JSON.stringify(record)
}

/** The production entry point — the profile root is `getPaths().root`. */
export function loadAuditSigningKey(): Promise<AuditIdentity> {
  if (!cached) {
    cached = readOrCreateFrom(getPaths().root).catch((error) => {
      cached = null
      throw error
    })
  }
  return cached
}

/** The testable seam: the same load-or-create against an explicit profile root. */
export async function loadAuditSigningKeyFrom(profileRoot: string): Promise<AuditIdentity> {
  return readOrCreateFrom(profileRoot)
}

async function readOrCreateFrom(profileRoot: string): Promise<AuditIdentity> {
  const file = join(profileRoot, SEAL_KEY_FILE)
  let raw: string | null = null
  try {
    raw = await fs.readFile(file, 'utf8')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code && code !== 'ENOENT') {
      throw new Error(
        `The existing audit signing key at ${file} could not be read: ${(error as Error).message}. ` +
          'Refusing to mint a replacement, because every line already signed under it would become unverifiable.',
        { cause: error }
      )
    }
  }

  if (raw !== null) {
    /* A stored key file exists. Nothing below may create a new key. */
    let record: { secret?: unknown; pqPrivateKey?: unknown }
    try {
      record = JSON.parse(raw) as { secret?: unknown; pqPrivateKey?: unknown }
    } catch (error) {
      throw new Error(
        `The existing audit signing key at ${file} is corrupt and could not be parsed ` +
          `(${(error as Error).message}); refusing to mint a new key so prior signed evidence stays verifiable.`,
        { cause: error }
      )
    }
    const stored = open(record.secret)
    if (!stored) {
      throw new Error(
        `The existing audit signing key at ${file} could not be decrypted; refusing to mint a new key ` +
          'so prior signed evidence stays verifiable. Restore the OS keychain that sealed it (or recover ' +
          'the profile holding it) and try again — an audit log signed under a second key would prove nothing.'
      )
    }
    let pqHex = openPqPrivateKey(record.pqPrivateKey)
    if (!pqHex && record.pqPrivateKey !== undefined) {
      console.warn('[audit] sealed post-quantum key could not be opened; signing with Ed25519 only.')
    }
    if (!pqHex && record.pqPrivateKey === undefined) {
      pqHex = mintPqPrivateKeyHex()
      if (pqHex) {
        try {
          await atomicWriteFile(
            file,
            JSON.stringify({ secret: record.secret, pqPrivateKey: seal(pqHex) }),
            { mode: 0o600 }
          )
        } catch (error) {
          console.warn('[audit] could not persist the post-quantum key upgrade:', error)
          pqHex = undefined
        }
      }
    }
    return auditIdentityFromSeed(deriveSigningSeed(stored), pqHex)
  }

  if (!keychainUsable()) {
    throw new Error(
      'The operating system keychain is unavailable, so the audit log cannot be signed. ' +
        'Sign in to a desktop session with a keychain (or enable one) and try again — ' +
        'an unsigned audit log would prove nothing.'
    )
  }

  const secret = randomBytes(32).toString('hex')
  /* Owner-only, fsynced, and renamed into place: a half-written key file is a
   * lost key, and a world-readable one is a leaked signing secret. */
  const pqHex = mintPqPrivateKeyHex()
  await atomicWriteFile(file, sealRecord(secret, pqHex), { mode: 0o600 })
  return auditIdentityFromSeed(deriveSigningSeed(secret), pqHex)
}

/* ── Synchronous variants ──────────────────────────────────────────────────────
 *
 * The Nomos gate constructs its kill switch synchronously and its decisions are
 * synchronous by contract, so the kill switch's chain-backed authority needs the
 * signing identity without an await. These are the same load-or-create rules as
 * the async half above — same file, same seed, same refusal to rotate a key that
 * exists but cannot be opened — with synchronous fs calls. There is no second
 * key: whichever loader runs first creates the one file both later read.
 */

/** Production sync loader — the profile root is `getPaths().root`. */
export function loadAuditSigningKeySync(): AuditIdentity {
  return readOrCreateFromSync(getPaths().root)
}

/** The testable seam: the same load-or-create against an explicit profile root. */
export function loadAuditSigningKeySyncFrom(profileRoot: string): AuditIdentity {
  return readOrCreateFromSync(profileRoot)
}

function readOrCreateFromSync(profileRoot: string): AuditIdentity {
  const file = join(profileRoot, SEAL_KEY_FILE)
  let raw: string | null = null
  try {
    raw = readFileSync(file, 'utf8')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code && code !== 'ENOENT') {
      throw new Error(
        `The existing audit signing key at ${file} could not be read: ${(error as Error).message}. ` +
          'Refusing to mint a replacement, because every line already signed under it would become unverifiable.',
        { cause: error }
      )
    }
  }

  if (raw !== null) {
    let record: { secret?: unknown; pqPrivateKey?: unknown }
    try {
      record = JSON.parse(raw) as { secret?: unknown; pqPrivateKey?: unknown }
    } catch (error) {
      throw new Error(
        `The existing audit signing key at ${file} is corrupt and could not be parsed ` +
          `(${(error as Error).message}); refusing to mint a new key so prior signed evidence stays verifiable.`,
        { cause: error }
      )
    }
    const stored = open(record.secret)
    if (!stored) {
      throw new Error(
        `The existing audit signing key at ${file} could not be decrypted; refusing to mint a new key ` +
          'so prior signed evidence stays verifiable. Restore the OS keychain that sealed it (or recover ' +
          'the profile holding it) and try again — an audit log signed under a second key would prove nothing.'
      )
    }
    let pqHex = openPqPrivateKey(record.pqPrivateKey)
    if (!pqHex && record.pqPrivateKey !== undefined) {
      console.warn('[audit] sealed post-quantum key could not be opened; signing with Ed25519 only.')
    }
    if (!pqHex && record.pqPrivateKey === undefined) {
      pqHex = mintPqPrivateKeyHex()
      if (pqHex) {
        try {
          atomicWriteFileSync(
            file,
            JSON.stringify({ secret: record.secret, pqPrivateKey: seal(pqHex) }),
            { mode: 0o600 }
          )
        } catch (error) {
          console.warn('[audit] could not persist the post-quantum key upgrade:', error)
          pqHex = undefined
        }
      }
    }
    return auditIdentityFromSeed(deriveSigningSeed(stored), pqHex)
  }

  if (!keychainUsable()) {
    throw new Error(
      'The operating system keychain is unavailable, so the kill authority cannot be signed. ' +
        'Sign in to a desktop session with a keychain (or enable one) and try again — ' +
        'an unsigned kill-switch record would prove nothing.'
    )
  }

  const secret = randomBytes(32).toString('hex')
  const pqHex = mintPqPrivateKeyHex()
  atomicWriteFileSync(file, sealRecord(secret, pqHex), { mode: 0o600 })
  return auditIdentityFromSeed(deriveSigningSeed(secret), pqHex)
}
