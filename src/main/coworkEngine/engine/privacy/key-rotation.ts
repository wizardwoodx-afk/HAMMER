// Key lifecycle for field and vault encryption.
//
// currentKeyId() is stable per process boot and is derived from the key
// fingerprint, never the key material. rotateEnvelopesInRecord and
// rotateFieldEnvelopes re-bind fc1.* envelopes from one AAD context to another.
// rotateVaultEnvelopes re-seals vault entries with fresh IVs under the current
// master key; entries written under a previous boot's key fail retrieval and are
// reported as failures rather than silently skipped.
//
// True master-key replacement remains a manual operator procedure: export the
// secrets, change the key source on every process, restart, and re-store.

import { domainError, err, ok, attempt, isDomainError } from './types'
import type { DomainError, Result } from './types'
import { createHash } from 'node:crypto'
import { fieldCrypto, fieldMasterKeyFingerprint } from './field-crypto'
import { privacyRepositories, privacyVault } from './types'

// ---------------------------------------------------------------------------
// Process-scoped rotation state
// ---------------------------------------------------------------------------

interface KeyRotationGlobal {
  privacyBootEpoch?: number
  privacyLastFieldRotation?: number
  privacyLastVaultRotation?: number
}

const rotationGlobals = globalThis as unknown as KeyRotationGlobal

const BOOT_EPOCH: number =
  rotationGlobals.privacyBootEpoch ?? (rotationGlobals.privacyBootEpoch = Date.now())

/** Suggested rotation cadence: 90 days. */
export const ROTATION_CADENCE_MS = 90 * 86_400_000

// ---------------------------------------------------------------------------
// Error helper
// ---------------------------------------------------------------------------

/** The canonical KEY_ROTATION_REQUIRED error for overdue rotations. */
export function keyRotationRequiredError(overdueMs: number): DomainError {
  return domainError(
    'KEY_ROTATION_REQUIRED',
    `Encryption key rotation is overdue by ${Math.floor(overdueMs / 86_400_000)} day(s); rotate before further envelope writes.`,
    { details: { overdueMs } },
  )
}

// ---------------------------------------------------------------------------
// Key identity
// ---------------------------------------------------------------------------

/** Stable per-process id of the active field master key. */
export function currentKeyId(): string {
  const digest = createHash('sha256')
    .update(`${fieldMasterKeyFingerprint()}:${BOOT_EPOCH}`, 'utf8')
    .digest('hex')
  return `kr_${digest.slice(0, 8)}`
}

// ---------------------------------------------------------------------------
// Context-binding rotation
// ---------------------------------------------------------------------------

/**
 * Re-bind every fc1.* envelope in a flat record from oldContext to newContext.
 * Envelopes that fail the old binding are passed through unchanged; only
 * successfully rotated entries are counted.
 */
export function rotateEnvelopesInRecord(
  record: Record<string, string>,
  oldContext: string,
  newContext: string,
): Result<Record<string, string>> {
  try {
    const out: Record<string, string> = {}
    for (const key of Object.keys(record)) {
      const value = record[key]
      if (typeof value !== 'string') {
        throw domainError('INVALID_INPUT', `Record field '${key}' is not a string envelope.`, {
          details: { field: key },
        })
      }
      if (!value.startsWith('fc1.')) {
        out[key] = value
        continue
      }
      const rotated = fieldCrypto.rotateContext(value, oldContext, newContext)
      out[key] = rotated.ok ? rotated.value : value
    }
    rotationGlobals.privacyLastFieldRotation = Date.now()
    return ok(out)
  } catch (thrown) {
    if (isDomainError(thrown)) return err(thrown)
    return err(domainError('INTERNAL', thrown instanceof Error ? thrown.message : String(thrown), { retryable: true }))
  }
}

/** Re-bind envelope-shaped strings inside external connection metadata JSON. */
export async function rotateFieldEnvelopes(
  oldContext: string,
  newContext: string,
): Promise<Result<{ rotated: number }>> {
  return attempt(async () => {
    const connections = await privacyRepositories().composioConnections.listMeta()
    let rotated = 0
    for (const connection of connections) {
      let meta: unknown
      try {
        meta = JSON.parse(connection.connectionMetaJson)
      } catch {
        continue
      }
      const walk = (value: unknown): unknown => {
        if (typeof value === 'string') {
          if (!value.startsWith('fc1.')) return value
          const result = fieldCrypto.rotateContext(value, oldContext, newContext)
          if (result.ok) {
            rotated += 1
            return result.value
          }
          return value
        }
        if (Array.isArray(value)) return value.map(walk)
        if (typeof value === 'object' && value !== null) {
          const out: Record<string, unknown> = {}
          for (const key of Object.keys(value as Record<string, unknown>)) {
            out[key] = walk((value as Record<string, unknown>)[key])
          }
          return out
        }
        return value
      }
      const walked = walk(meta)
      if (walked !== meta) {
        await privacyRepositories().composioConnections.updateMeta(connection.id, JSON.stringify(walked))
      }
    }
    if (rotated > 0) rotationGlobals.privacyLastFieldRotation = Date.now()
    return { rotated }
  })
}

// ---------------------------------------------------------------------------
// Vault envelope re-sealing
// ---------------------------------------------------------------------------

export interface VaultRotationReport {
  readonly rotated: number
  readonly failed: ReadonlyArray<{ readonly keyPath: string; readonly code: string }>
}

/**
 * Re-seal every vault entry: retrieve plaintext -> rotate with the same value
 * so the store re-encrypts under a fresh IV. This does not change the master
 * key; entries that cannot be retrieved are reported in `failed`.
 */
export async function rotateVaultEnvelopes(): Promise<Result<VaultRotationReport>> {
  return attempt(async () => {
    const keyPaths = await privacyRepositories().vaultEntries.listKeyPaths()
    let rotated = 0
    const failed: Array<{ keyPath: string; code: string }> = []
    for (const keyPath of keyPaths) {
      const retrieved = await privacyVault().retrieve(keyPath)
      if (!retrieved.ok) {
        failed.push({ keyPath, code: retrieved.error.code })
        continue
      }
      const resealed = await privacyVault().rotate(keyPath, retrieved.value)
      if (!resealed.ok) {
        failed.push({ keyPath, code: resealed.error.code })
        continue
      }
      rotated += 1
    }
    rotationGlobals.privacyLastVaultRotation = Date.now()
    return { rotated, failed }
  })
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

export interface RotationStatus {
  readonly currentKeyId: string
  readonly lastRotationAt: number | null
  readonly dueInMs: number
  readonly overdue: boolean
}

/**
 * Rotation posture. When no rotation has happened the rotation is due
 * immediately, so an unrotated deployment reports itself from day one.
 */
export function rotationStatus(): RotationStatus {
  const last = rotationGlobals.privacyLastFieldRotation ?? rotationGlobals.privacyLastVaultRotation ?? null
  const dueAt = last === null ? 0 : last + ROTATION_CADENCE_MS
  const dueInMs = last === null ? 0 : Math.max(0, dueAt - Date.now())
  return {
    currentKeyId: currentKeyId(),
    lastRotationAt: last,
    dueInMs,
    overdue: dueInMs === 0,
  }
}

export const keyRotation = {
  currentKeyId,
  rotateEnvelopesInRecord,
  rotateFieldEnvelopes,
  rotateVaultEnvelopes,
  rotationStatus,
} as const
