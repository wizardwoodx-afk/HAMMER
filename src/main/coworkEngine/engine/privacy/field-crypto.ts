// Field-level AES-256-GCM envelope encryption.
//
// Structured records containing sensitive columns are encrypted per field with
// authenticated encryption, where the AAD context string binds each ciphertext
// to its field purpose. Moving an envelope between contexts fails the GCM tag.
//
// Wire format ('fc1' = field-crypto v1):
//   fc1.<base64(iv,12B)>.<base64(ciphertext)>.<base64(authTag,16B)>
//
// The 32-byte key is derived with scryptSync from PRIVACY_FIELD_MASTER_KEY when
// set, otherwise from a per-process random secret. A stable environment value
// is required for envelopes to survive a restart. The key is memoized on
// globalThis so hot reloads keep one key per process. Plaintext and key material
// are never logged here.

import { domainError, err, ok, attempt } from './types'
import type { Result } from './types'
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'

// ---------------------------------------------------------------------------
// Master key derivation
// ---------------------------------------------------------------------------

interface FieldCryptoGlobal {
  privacyFieldMasterKey?: Buffer
  privacyFieldBootSecret?: Buffer
}

const fieldGlobals = globalThis as unknown as FieldCryptoGlobal

const KEY_BYTES = 32
const IV_BYTES = 12
const AUTH_TAG_BYTES = 16
const ENVELOPE_PREFIX = 'fc1.'
const SCRYPT_SALT = 'privacy-field-crypto-v1'

function sha256Hex(value: Buffer | string): string {
  return createHash('sha256').update(value).digest('hex')
}

function bootSecret(): Buffer {
  return fieldGlobals.privacyFieldBootSecret ?? (fieldGlobals.privacyFieldBootSecret = randomBytes(32))
}

/**
 * Derive the field master key. Without PRIVACY_FIELD_MASTER_KEY the key comes
 * from a per-process random secret, so envelopes written by an earlier process
 * cannot be decrypted after a restart. Set the environment value (>= 16 chars)
 * for durable encryption.
 */
function deriveMasterKey(): Buffer {
  const envMaterial = process.env.PRIVACY_FIELD_MASTER_KEY
  if (typeof envMaterial === 'string' && envMaterial.length >= 16) {
    return scryptSync(envMaterial, SCRYPT_SALT, KEY_BYTES)
  }
  return scryptSync(bootSecret(), SCRYPT_SALT, KEY_BYTES)
}

const FIELD_MASTER_KEY: Buffer =
  fieldGlobals.privacyFieldMasterKey ??
  (fieldGlobals.privacyFieldMasterKey = deriveMasterKey())

/** Log-safe fingerprint of the active key (sha256 prefix). */
export function fieldMasterKeyFingerprint(): string {
  return sha256Hex(FIELD_MASTER_KEY).slice(0, 16)
}

// ---------------------------------------------------------------------------
// Envelope primitives
// ---------------------------------------------------------------------------

function bytesEqual(a: Buffer, b: Buffer): boolean {
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

function hasEnvelopePrefix(envelope: string): boolean {
  const bytes = Buffer.from(envelope, 'utf8')
  const prefix = Buffer.from(ENVELOPE_PREFIX, 'utf8')
  if (bytes.length < prefix.length) return false
  return bytesEqual(bytes.subarray(0, prefix.length), prefix)
}

/** Encrypt one field. context is AAD: it authenticates the ciphertext's purpose. */
export function encryptField(plaintext: string, context: string): string {
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', FIELD_MASTER_KEY, iv)
  cipher.setAAD(Buffer.from(context, 'utf8'))
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const authTag = cipher.getAuthTag()
  if (authTag.length !== AUTH_TAG_BYTES) {
    throw new Error(`field-crypto: GCM auth tag length ${authTag.length} != ${AUTH_TAG_BYTES}`)
  }
  return (
    ENVELOPE_PREFIX +
    `${iv.toString('base64')}.${ciphertext.toString('base64')}.${authTag.toString('base64')}`
  )
}

interface EnvelopeParts {
  readonly iv: Buffer
  readonly ciphertext: Buffer
  readonly authTag: Buffer
}

function parseEnvelope(envelope: string): Result<EnvelopeParts> {
  if (typeof envelope !== 'string' || !hasEnvelopePrefix(envelope)) {
    return err(
      domainError('INVALID_INPUT', 'Field envelope must start with the fc1. version marker.', {
        details: { field: 'envelope' },
      }),
    )
  }
  const parts = envelope.slice(ENVELOPE_PREFIX.length).split('.')
  if (parts.length !== 3) {
    return err(
      domainError('INVALID_INPUT', 'Field envelope must have exactly iv.ciphertext.tag segments.', {
        details: { field: 'envelope' },
      }),
    )
  }
  const iv = Buffer.from(parts[0] ?? '', 'base64')
  const ciphertext = Buffer.from(parts[1] ?? '', 'base64')
  const authTag = Buffer.from(parts[2] ?? '', 'base64')
  if (iv.length !== IV_BYTES || authTag.length !== AUTH_TAG_BYTES || ciphertext.length === 0) {
    return err(
      domainError('INVALID_INPUT', 'Field envelope segments have invalid lengths.', {
        details: { field: 'envelope' },
      }),
    )
  }
  return ok({ iv, ciphertext, authTag })
}

/**
 * Decrypt one field. Any tag mismatch — wrong key, wrong AAD context, or
 * tampering — fails closed with ENVELOPE_DECRYPT_FAILED.
 */
export function decryptField(envelope: string, context: string): Result<string> {
  const parsed = parseEnvelope(envelope)
  if (!parsed.ok) return parsed
  const { iv, ciphertext, authTag } = parsed.value
  try {
    const decipher = createDecipheriv('aes-256-gcm', FIELD_MASTER_KEY, iv)
    decipher.setAAD(Buffer.from(context, 'utf8'))
    decipher.setAuthTag(authTag)
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    return ok(plaintext.toString('utf8'))
  } catch {
    return err(
      domainError(
        'ENVELOPE_DECRYPT_FAILED',
        'Field envelope failed AES-256-GCM authentication (wrong key, wrong context binding, or tampered).',
        { retryable: false },
      ),
    )
  }
}

/** Re-bind an envelope from one AAD context to another with a fresh IV. */
export function rotateContext(oldEnvelope: string, oldContext: string, newContext: string): Result<string> {
  const plaintext = decryptField(oldEnvelope, oldContext)
  if (!plaintext.ok) return plaintext
  return ok(encryptField(plaintext.value, newContext))
}

// ---------------------------------------------------------------------------
// Record helpers (all-or-nothing)
// ---------------------------------------------------------------------------

const MAX_FIELDS_PER_RECORD = 256
const MAX_FIELD_CHARS = 65_536

function validateField(name: string, value: string): Result<{ name: string; value: string }> {
  if (name.length === 0 || name.length > 200) {
    return err(domainError('INVALID_INPUT', 'Field names must be 1-200 characters.', { details: { field: name } }))
  }
  if (typeof value !== 'string' || value.length === 0) {
    return err(
      domainError('INVALID_INPUT', `Field '${name}' must be a non-empty string to encrypt.`, { details: { field: name } }),
    )
  }
  if (value.length > MAX_FIELD_CHARS) {
    return err(
      domainError(
        'INVALID_INPUT',
        `Field '${name}' exceeds ${MAX_FIELD_CHARS} characters — encrypt large blobs through the vault instead.`,
        { details: { field: name } },
      ),
    )
  }
  return ok({ name, value })
}

/**
 * Encrypt a flat string record under per-field AAD contexts
 * `${contextPrefix}:${key}` so each field is bound to its own name.
 */
export function encryptRecord(fields: Record<string, string>, contextPrefix: string): Record<string, string> {
  const names = Object.keys(fields)
  if (names.length > MAX_FIELDS_PER_RECORD) {
    throw domainError(
      'INVALID_INPUT',
      `encryptRecord accepts at most ${MAX_FIELDS_PER_RECORD} fields per call.`,
      { details: { count: names.length } },
    )
  }
  const out: Record<string, string> = {}
  for (const name of names) {
    const checked = validateField(name, fields[name] ?? '')
    if (!checked.ok) throw checked.error
    out[name] = encryptField(checked.value.value, `${contextPrefix}:${name}`)
  }
  return out
}

/** Decrypt a whole record. If any field fails, nothing is returned. */
export function decryptRecord(
  encrypted: Record<string, string>,
  contextPrefix: string,
): Result<Record<string, string>> {
  const names = Object.keys(encrypted)
  if (names.length > MAX_FIELDS_PER_RECORD) {
    return err(
      domainError(
        'INVALID_INPUT',
        `decryptRecord accepts at most ${MAX_FIELDS_PER_RECORD} fields per call.`,
        { details: { count: names.length } },
      ),
    )
  }
  const out: Record<string, string> = {}
  for (const name of names) {
    const envelope = encrypted[name] ?? ''
    const plaintext = decryptField(envelope, `${contextPrefix}:${name}`)
    if (!plaintext.ok) {
      return err(
        domainError(
          'ENVELOPE_DECRYPT_FAILED',
          `Record decryption aborted: field '${name}' failed authentication; nothing is returned.`,
          { details: { field: name } },
        ),
      )
    }
    out[name] = plaintext.value
  }
  return ok(out)
}

/** Verify the encrypt/decrypt path and report the active key fingerprint. */
export function selfTest(): Promise<Result<{ keyFingerprint: string }>> {
  return attempt(() => {
    const probe = `privacy-field-crypto-selftest-${Date.now()}`
    const envelope = encryptField(probe, 'privacy:selftest')
    const roundTrip = decryptField(envelope, 'privacy:selftest')
    if (!roundTrip.ok) throw roundTrip.error
    if (roundTrip.value !== probe) {
      throw domainError('ENVELOPE_DECRYPT_FAILED', 'Field crypto self-test round-trip mismatch.')
    }
    return { keyFingerprint: fieldMasterKeyFingerprint() }
  })
}

export const fieldCrypto = {
  encryptField,
  decryptField,
  rotateContext,
  encryptRecord,
  decryptRecord,
  selfTest,
  fieldMasterKeyFingerprint,
} as const
