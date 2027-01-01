/**
 * Authenticated encryption for locally held secret material.
 *
 * Secrets are sealed with AES-256-GCM under a key supplied by the caller. An
 * AAD context binds each envelope to its purpose, so moving a ciphertext from
 * one purpose to another fails authentication. The key is never read from a
 * global or from the environment; each store instance owns its own copy.
 *
 * Envelope format: sc1.<context>.<iv>.<ciphertext>.<tag> (base64url segments).
 * Plaintext and key bytes never appear in a returned view.
 */

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto'
import { domainError, err, ok, type Result } from './types'

const IV_BYTES = 12
const TAG_BYTES = 16
const KEY_BYTES = 32
const ENVELOPE_PREFIX = 'sc1.'
const KEY_PATH_RE = /^[A-Za-z0-9._-]{3,120}$/
const MAX_SECRET_CHARS = 8192

/** Metadata-safe description of a stored secret. */
export interface SecretView {
  readonly keyPath: string
  readonly context: string
  readonly fingerprint: string
  readonly updatedAt: number
}

interface StoredSecret {
  readonly envelope: string
  readonly context: string
  readonly fingerprint: string
  readonly updatedAt: number
}

/** In-memory secret vault with the same surface a persistent adapter would expose. */
export interface SecretStore {
  /** Encrypt one value; the context is authenticated but not kept secret. */
  seal(secret: string, context: string): Result<string>
  /** Decrypt one envelope, failing closed on wrong key, context or tampering. */
  open(envelope: string): Result<string>
  /** Upsert an encrypted value at a key path. */
  store(input: {
    keyPath: string
    secret: string
    context: string
    updatedAt?: number
  }): Result<SecretView>
  /** Read and authenticate a stored value. */
  retrieve(keyPath: string, context: string): Result<string>
  /** Delete a stored value. */
  remove(keyPath: string): Result<{ removed: true }>
  /** True when a value exists at the key path. */
  has(keyPath: string): boolean
  /** All key paths, sorted for deterministic inspection. */
  paths(): ReadonlyArray<string>
  /** Short log-safe fingerprint of the active key. */
  fingerprint(): string
}

function sha256Hex(value: Buffer | string): string {
  return createHash('sha256').update(value).digest('hex')
}

function hexEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8')
  const right = Buffer.from(b, 'utf8')
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

function validateKeyPath(keyPath: string): Result<string> {
  if (typeof keyPath !== 'string' || !KEY_PATH_RE.test(keyPath)) {
    return err(
      domainError('INVALID_INPUT', 'Secret key path must be 3-120 chars of letters, digits, dots, underscores or dashes.', {
        details: { field: 'keyPath' },
      }),
    )
  }
  return ok(keyPath)
}

function validateSecret(secret: string): Result<string> {
  if (typeof secret !== 'string' || secret.length === 0 || secret.length > MAX_SECRET_CHARS) {
    return err(
      domainError('INVALID_INPUT', `Secret must be a non-empty string of at most ${MAX_SECRET_CHARS} characters.`, {
        details: { field: 'secret' },
      }),
    )
  }
  return ok(secret)
}

function validateContext(context: string): Result<string> {
  if (typeof context !== 'string' || context.trim().length === 0) {
    return err(
      domainError('INVALID_INPUT', 'Encryption context must be a non-empty string.', {
        details: { field: 'context' },
      }),
    )
  }
  return ok(context)
}

function encodeEnvelope(context: string, iv: Buffer, ciphertext: Buffer, authTag: Buffer): string {
  return [
    ENVELOPE_PREFIX.slice(0, -1),
    Buffer.from(context, 'utf8').toString('base64url'),
    iv.toString('base64url'),
    ciphertext.toString('base64url'),
    authTag.toString('base64url'),
  ].join('.')
}

interface EnvelopeParts {
  readonly context: string
  readonly iv: Buffer
  readonly ciphertext: Buffer
  readonly authTag: Buffer
}

function parseEnvelope(envelope: string): Result<EnvelopeParts> {
  if (typeof envelope !== 'string' || !envelope.startsWith(ENVELOPE_PREFIX)) {
    return err(domainError('INVALID_INPUT', 'Secret envelope has an unknown version marker.'))
  }
  const parts = envelope.slice(ENVELOPE_PREFIX.length).split('.')
  if (parts.length !== 4) {
    return err(domainError('INVALID_INPUT', 'Secret envelope must have context, iv, ciphertext and tag segments.'))
  }
  const context = Buffer.from(parts[0] ?? '', 'base64url').toString('utf8')
  const iv = Buffer.from(parts[1] ?? '', 'base64url')
  const ciphertext = Buffer.from(parts[2] ?? '', 'base64url')
  const authTag = Buffer.from(parts[3] ?? '', 'base64url')
  if (context.length === 0 || iv.length !== IV_BYTES || authTag.length !== TAG_BYTES || ciphertext.length === 0) {
    return err(domainError('INVALID_INPUT', 'Secret envelope segments have invalid lengths.'))
  }
  return ok({ context, iv, ciphertext, authTag })
}

/**
 * Build a secret store around a 32-byte key. An invalid key is reported as a
 * Result so callers can surface it without a thrown exception.
 */
export function createSecretStore(key: Uint8Array): Result<SecretStore> {
  if (key.length !== KEY_BYTES) {
    return err(
      domainError('INVALID_INPUT', `Secret key must be exactly ${KEY_BYTES} bytes.`, {
        details: { field: 'key' },
      }),
    )
  }
  const masterKey = Buffer.from(key)
  const entries = new Map<string, StoredSecret>()

  function seal(secret: string, context: string): Result<string> {
    const checkedSecret = validateSecret(secret)
    if (!checkedSecret.ok) return checkedSecret
    const checkedContext = validateContext(context)
    if (!checkedContext.ok) return checkedContext
    try {
      const iv = randomBytes(IV_BYTES)
      const cipher = createCipheriv('aes-256-gcm', masterKey, iv)
      cipher.setAAD(Buffer.from(checkedContext.value, 'utf8'))
      const ciphertext = Buffer.concat([cipher.update(checkedSecret.value, 'utf8'), cipher.final()])
      const authTag = cipher.getAuthTag()
      if (authTag.length !== TAG_BYTES) {
        return err(domainError('INTERNAL', 'Secret encryption produced an invalid authentication tag.'))
      }
      return ok(encodeEnvelope(checkedContext.value, iv, ciphertext, authTag))
    } catch {
      return err(domainError('INTERNAL', 'Secret encryption failed.'))
    }
  }

  function open(envelope: string): Result<string> {
    const parsed = parseEnvelope(envelope)
    if (!parsed.ok) return parsed
    try {
      const decipher = createDecipheriv('aes-256-gcm', masterKey, parsed.value.iv)
      decipher.setAAD(Buffer.from(parsed.value.context, 'utf8'))
      decipher.setAuthTag(parsed.value.authTag)
      const plaintext = Buffer.concat([decipher.update(parsed.value.ciphertext), decipher.final()])
      return ok(plaintext.toString('utf8'))
    } catch {
      return err(
        domainError(
          'VAULT_DECRYPT_FAILED',
          'Secret envelope failed AES-256-GCM authentication (wrong key, wrong context or tampered bytes).',
        ),
      )
    }
  }

  function store(input: {
    keyPath: string
    secret: string
    context: string
    updatedAt?: number
  }): Result<SecretView> {
    const path = validateKeyPath(input.keyPath)
    if (!path.ok) return path
    const encrypted = seal(input.secret, input.context)
    if (!encrypted.ok) return encrypted
    const fingerprint = sha256Hex(input.secret)
    const updatedAt = input.updatedAt ?? 0
    entries.set(path.value, {
      envelope: encrypted.value,
      context: input.context,
      fingerprint,
      updatedAt,
    })
    return ok({ keyPath: path.value, context: input.context, fingerprint, updatedAt })
  }

  function retrieve(keyPath: string, context: string): Result<string> {
    const path = validateKeyPath(keyPath)
    if (!path.ok) return path
    const checkedContext = validateContext(context)
    if (!checkedContext.ok) return checkedContext
    const entry = entries.get(path.value)
    if (entry === undefined) {
      return err(domainError('VAULT_KEY_MISSING', `No stored secret exists at '${path.value}'.`, {
        details: { keyPath: path.value },
      }))
    }
    if (entry.context !== checkedContext.value) {
      return err(
        domainError('VAULT_DECRYPT_FAILED', 'Stored secret is bound to a different context.', {
          details: { keyPath: path.value },
        }),
      )
    }
    const plaintext = open(entry.envelope)
    if (!plaintext.ok) return plaintext
    if (!hexEqual(sha256Hex(plaintext.value), entry.fingerprint)) {
      return err(
        domainError('VAULT_DECRYPT_FAILED', 'Stored secret failed its plaintext fingerprint check.', {
          details: { keyPath: path.value },
        }),
      )
    }
    return plaintext
  }

  function remove(keyPath: string): Result<{ removed: true }> {
    const path = validateKeyPath(keyPath)
    if (!path.ok) return path
    if (!entries.delete(path.value)) {
      return err(domainError('NOT_FOUND', `No stored secret exists at '${path.value}'.`, {
        details: { keyPath: path.value },
      }))
    }
    return ok({ removed: true as const })
  }

  return ok({
    seal,
    open,
    store,
    retrieve,
    remove,
    has: (keyPath) => entries.has(keyPath),
    paths: () => [...entries.keys()].sort(),
    fingerprint: () => sha256Hex(masterKey).slice(0, 16),
  })
}
