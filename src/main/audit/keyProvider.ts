import type { AuditIdentity } from './identity'
import { loadAuditSigningKey, loadAuditSigningKeySync, loadAuditSigningKeySyncFrom } from './keychain'

/**
 * Supplies the signing identity. Kept as an injectable provider so the pure
 * ledger tests and the exported-file verifier never touch the Electron
 * keychain — a verifier can be handed `auditVerifierFromPublicKey` instead.
 */
export type AuditIdentityProvider = () => Promise<AuditIdentity>

/** The production provider. */
export async function getDefaultAuditIdentity(): Promise<AuditIdentity> {
  return loadAuditSigningKey()
}

/**
 * Synchronous counterpart for the kill switch's chain-backed authority. The
 * gate is synchronous by contract, so it cannot await the keychain; the same
 * load-or-create rules apply (see keychain.ts). There is no second key:
 * whichever loader runs first creates the one file both later read.
 */
export function getDefaultAuditIdentitySync(): AuditIdentity {
  return loadAuditSigningKeySync()
}

/** Sync identity from an explicit profile root — the testable seam. */
export function auditIdentitySyncFrom(profileRoot: string): AuditIdentity {
  return loadAuditSigningKeySyncFrom(profileRoot)
}
