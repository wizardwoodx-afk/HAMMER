/**
 * SelfImpulse anti-tamper - sealed, machine-bound licenses.
 *
 * Offline-first entitlement: verification never phones home, because an app
 * that needs the network to prove a license hands an attacker a trivial
 * challenge/response bypass. Everything is local cryptography.
 *
 *   ['S','I','L','1'][version u8][schemeId u8][claimsLen u32be]
 *   [canonical JSON claims][schemeId u8][signature]
 *
 * What a sealed license can prove and what the verifier enforces:
 *  - the claims were signed by the issuer key (Ed25519 by default),
 *  - the claim bytes are canonical (no mutation between parse and signature),
 *  - the license is not expired (a configurable grace window still verifies,
 *    flagged `inGrace`),
 *  - the license is bound to this machine's fingerprint when it carries a
 *    binding (`'any'` is the explicit site-license escape),
 *  - the license id is not on the local revocation list,
 *  - the license is not older than the install's rollback watermark - which
 *    defeats "restore the expired license from a backup".
 *
 * The default machine signals use `node:os`, so they are main-process only;
 * every function takes injected signals in tests.
 */

import os from 'node:os'
import { SelfImpulseError, canonicalJson } from '@shared/contracts'
import { concat, domainHash, toHex, utf8, utf8Strict, writeU32be, readU32be } from './crypto'
import { registerCacheWipe } from './canary'
import {
  DEFAULT_SIGNATURE_SCHEME_ID,
  decodeSignatureBlob,
  encodeSignatureBlob,
  signMessage,
  verifyMessage
} from './signing'

export const LICENSE_MAGIC = 'SIL1'
export const LICENSE_BLOB_VERSION = 1
export const LICENSE_HEADER_LEN = 4 + 1 + 1 + 4
export const LICENSE_SIGNATURE_DOMAIN = 'selfimpulse/v1/license-claims'
export const LICENSE_TIERS = ['free', 'pro', 'team', 'enterprise'] as const
export type LicenseTier = (typeof LICENSE_TIERS)[number]

// ---------------------------------------------------------------------------
// Claims
// ---------------------------------------------------------------------------

export interface LicenseClaims {
  /** Unique license id; revocation lists key on it. */
  readonly licenseId: string
  readonly appId: string
  readonly licensee: string
  /** Entitlement names, e.g. `connectors.slack`, `vault.e2ee`. */
  readonly features: readonly string[]
  readonly tier: LicenseTier
  /** Epoch ms when the license was issued. */
  readonly issuedAt: number
  /** Epoch ms when the license ceases to be valid. */
  readonly expiresAt: number
  /**
   * Machine fingerprint the license is pinned to. null = unbound (dev/CI -
   * treat as suspicious in production); 'any' = site license.
   */
  readonly machineBinding: string | null
}

export interface VerifiedLicense {
  readonly claims: LicenseClaims
  readonly schemeId: number
  /** True when expiry is inside the grace window (still valid, flagged). */
  readonly inGrace: boolean
  readonly remainingMs: number
  readonly features: ReadonlySet<string>
  readonly verifiedAt: number
}

// ---------------------------------------------------------------------------
// Wire format
// ---------------------------------------------------------------------------

export interface ParsedLicenseBlob {
  readonly version: number
  readonly schemeId: number
  readonly claimsBytes: Uint8Array
  readonly signature: Uint8Array
}

/** Canonical JSON of the claim set - the exact bytes that get signed. */
export function licenseClaimsCanonicalJson(claims: LicenseClaims): string {
  return canonicalJson({
    appId: claims.appId,
    expiresAt: claims.expiresAt,
    features: [...claims.features],
    issuedAt: claims.issuedAt,
    licensee: claims.licensee,
    licenseId: claims.licenseId,
    machineBinding: claims.machineBinding,
    tier: claims.tier
  })
}

/** Wraps claim bytes and a signature blob in the license envelope. */
export function licenseBlob(
  claimsBytes: Uint8Array,
  signatureBlob: Uint8Array,
  schemeId = DEFAULT_SIGNATURE_SCHEME_ID
): Uint8Array {
  if (claimsBytes.length === 0 || claimsBytes.length > 1024 * 1024) {
    throw new SelfImpulseError('INVALID_INPUT', 'license claims length out of range', {
      details: { length: claimsBytes.length }
    })
  }
  if (signatureBlob.length < 2) {
    throw new SelfImpulseError('INVALID_INPUT', 'license signature blob is empty')
  }
  const header = new Uint8Array(LICENSE_HEADER_LEN)
  for (let i = 0; i < 4; i++) header[i] = LICENSE_MAGIC.charCodeAt(i)
  header[4] = LICENSE_BLOB_VERSION
  header[5] = schemeId
  header.set(writeU32be(claimsBytes.length), 6)
  return concat(header, claimsBytes, signatureBlob)
}

/** Splits the license envelope; malformed input raises a typed error. */
export function parseLicenseBlob(blob: Uint8Array): ParsedLicenseBlob {
  if (!(blob instanceof Uint8Array) || blob.length < LICENSE_HEADER_LEN + 2) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'license blob truncated', {
      details: { length: blob?.length ?? 0 }
    })
  }
  for (let i = 0; i < 4; i++) {
    if (blob[i] !== LICENSE_MAGIC.charCodeAt(i)) {
      throw new SelfImpulseError('STORAGE_CORRUPT', 'license blob magic mismatch')
    }
  }
  if (blob[4] !== LICENSE_BLOB_VERSION) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'unsupported license blob version', {
      details: { version: blob[4] }
    })
  }
  const claimsLen = readU32be(blob, 6)
  if (claimsLen === 0 || claimsLen > 1024 * 1024) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'license claims length out of range', {
      details: { claimsLen }
    })
  }
  if (LICENSE_HEADER_LEN + claimsLen + 2 > blob.length) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'license claims truncated', {
      details: { claimsLen, blobLength: blob.length }
    })
  }
  return {
    version: LICENSE_BLOB_VERSION,
    schemeId: blob[5] as number,
    claimsBytes: blob.subarray(LICENSE_HEADER_LEN, LICENSE_HEADER_LEN + claimsLen),
    signature: blob.subarray(LICENSE_HEADER_LEN + claimsLen)
  }
}

// ---------------------------------------------------------------------------
// Issuing
// ---------------------------------------------------------------------------

export interface IssueLicenseOptions {
  readonly schemeId?: number
}

function assertClaims(claims: LicenseClaims): void {
  if (typeof claims.licenseId !== 'string' || claims.licenseId.length === 0 || claims.licenseId.length > 128) {
    throw new SelfImpulseError('INVALID_INPUT', 'licenseId must be a non-empty string (<=128 chars)')
  }
  if (typeof claims.appId !== 'string' || claims.appId.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'appId must be a non-empty string')
  }
  if (typeof claims.licensee !== 'string' || claims.licensee.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'licensee must be a non-empty string')
  }
  if (!Array.isArray(claims.features) || claims.features.some((f) => typeof f !== 'string' || f.length === 0)) {
    throw new SelfImpulseError('INVALID_INPUT', 'features must be an array of non-empty strings')
  }
  if (!(LICENSE_TIERS as readonly string[]).includes(claims.tier)) {
    throw new SelfImpulseError('INVALID_INPUT', 'unknown license tier', { details: { tier: claims.tier } })
  }
  if (!Number.isSafeInteger(claims.issuedAt) || claims.issuedAt <= 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'issuedAt must be a positive epoch ms')
  }
  if (!Number.isSafeInteger(claims.expiresAt) || claims.expiresAt <= 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'expiresAt must be a positive epoch ms')
  }
  if (claims.expiresAt <= claims.issuedAt) {
    throw new SelfImpulseError('INVALID_INPUT', 'expiresAt must be after issuedAt')
  }
  if (claims.machineBinding !== null && typeof claims.machineBinding !== 'string') {
    throw new SelfImpulseError('INVALID_INPUT', 'machineBinding must be a string or null')
  }
}

/** Issues a sealed license blob over canonical claims. */
export function issueLicense(
  claims: LicenseClaims,
  issuerSecretKey: Uint8Array,
  opts: IssueLicenseOptions = {}
): Uint8Array {
  assertClaims(claims)
  const schemeId = opts.schemeId ?? DEFAULT_SIGNATURE_SCHEME_ID
  const canonicalBytes = utf8(licenseClaimsCanonicalJson(claims))
  const message = domainHash(LICENSE_SIGNATURE_DOMAIN, canonicalBytes)
  const signature = signMessage(schemeId, issuerSecretKey, message)
  return licenseBlob(canonicalBytes, encodeSignatureBlob(schemeId, signature), schemeId)
}

// ---------------------------------------------------------------------------
// Verification
// ---------------------------------------------------------------------------

export interface VerifyLicenseOptions {
  /** Current machine fingerprint - required when the claims are bound. */
  readonly machineFingerprint?: string
  /** Clock injection; defaults to Date.now. */
  readonly now?: () => number
  /** Tolerated post-expiry operation, still valid and flagged. */
  readonly graceMs?: number
  /** Revoked license ids, typically loaded from the local revocation file. */
  readonly revocations?: readonly string[]
  /** Anti-rollback floor: claims.issuedAt below this is rejected. */
  readonly notBeforeWatermark?: number
  /** Treat unbound licenses (machineBinding null) as invalid. */
  readonly requireMachineBinding?: boolean
}

function parseClaims(claimsBytes: Uint8Array): LicenseClaims {
  let text: string
  try {
    text = utf8Strict(claimsBytes)
  } catch (cause) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'license claims are not valid UTF-8', { cause })
  }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'license claims are not valid JSON')
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'license claims are not an object')
  }
  const obj = json as Record<string, unknown>
  const licenseId = obj['licenseId']
  const appId = obj['appId']
  const licensee = obj['licensee']
  const features = obj['features']
  const tier = obj['tier']
  const issuedAt = obj['issuedAt']
  const expiresAt = obj['expiresAt']
  const machineBinding = obj['machineBinding']
  if (typeof licenseId !== 'string' || licenseId.length === 0) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'licenseId missing in claims')
  }
  if (typeof appId !== 'string' || appId.length === 0) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'appId missing in claims')
  }
  if (typeof licensee !== 'string' || licensee.length === 0) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'licensee missing in claims')
  }
  if (!Array.isArray(features) || features.some((f) => typeof f !== 'string')) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'features missing or malformed in claims')
  }
  if (typeof tier !== 'string' || !(LICENSE_TIERS as readonly string[]).includes(tier)) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'tier missing or unknown in claims', {
      details: { tier: String(tier) }
    })
  }
  if (typeof issuedAt !== 'number' || !Number.isSafeInteger(issuedAt)) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'issuedAt missing or malformed in claims')
  }
  if (typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt)) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'expiresAt missing or malformed in claims')
  }
  if (machineBinding !== null && typeof machineBinding !== 'string') {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'machineBinding malformed in claims')
  }
  return {
    licenseId,
    appId,
    licensee,
    features: [...(features as string[])],
    tier: tier as LicenseTier,
    issuedAt,
    expiresAt,
    machineBinding
  }
}

/**
 * Verifies a sealed license. Every failure is a typed SelfImpulseError:
 *  - STORAGE_CORRUPT      - malformed blob or claims,
 *  - SIGNATURE_INVALID    - the signature does not verify,
 *  - POLICY_DENIED        - expired, revoked, replayed or feature-less,
 *  - CONFINEMENT_DENIED   - machine binding missing or wrong.
 */
export function verifyLicense(
  blob: Uint8Array,
  issuerPublicKey: Uint8Array,
  opts: VerifyLicenseOptions = {}
): VerifiedLicense {
  const parsed = parseLicenseBlob(blob)
  const claims = parseClaims(parsed.claimsBytes)

  // Canonical re-serialization: the signature must cover exactly the bytes
  // the parsed claims mean.
  const canonicalText = utf8Strict(parsed.claimsBytes)
  if (canonicalText !== licenseClaimsCanonicalJson(claims)) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'license claims bytes are not canonical')
  }

  const message = domainHash(LICENSE_SIGNATURE_DOMAIN, parsed.claimsBytes)
  let signatureOk = false
  try {
    const decoded = decodeSignatureBlob(parsed.signature)
    signatureOk = verifyMessage(decoded.schemeId, issuerPublicKey, message, decoded.signature)
  } catch {
    // A malformed signature blob is simply not a valid signature.
  }
  if (!signatureOk) {
    throw new SelfImpulseError('SIGNATURE_INVALID', 'license signature does not verify under the issuer key', {
      details: { licenseId: claims.licenseId }
    })
  }

  const now = (opts.now ?? Date.now)()
  const graceMs = opts.graceMs ?? 0
  if (!Number.isSafeInteger(graceMs) || graceMs < 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'graceMs must be a non-negative integer')
  }

  if (now > claims.expiresAt + graceMs) {
    throw new SelfImpulseError('POLICY_DENIED', 'license expired beyond the grace window', {
      details: { licenseId: claims.licenseId, expiresAt: claims.expiresAt, now, graceMs }
    })
  }
  const inGrace = now > claims.expiresAt

  if (opts.requireMachineBinding && claims.machineBinding === null) {
    throw new SelfImpulseError('CONFINEMENT_DENIED', 'unbound license is not accepted in production mode', {
      details: { licenseId: claims.licenseId }
    })
  }
  if (claims.machineBinding !== null && claims.machineBinding !== 'any') {
    const fingerprint = opts.machineFingerprint
    if (fingerprint === undefined || fingerprint.length === 0) {
      throw new SelfImpulseError(
        'CONFINEMENT_DENIED',
        'machine-bound license verified without a machine fingerprint',
        { details: { licenseId: claims.licenseId } }
      )
    }
    if (fingerprint !== claims.machineBinding) {
      throw new SelfImpulseError('CONFINEMENT_DENIED', 'license is pinned to a different machine', {
        details: { licenseId: claims.licenseId }
      })
    }
  }

  if (opts.revocations?.includes(claims.licenseId)) {
    throw new SelfImpulseError('POLICY_DENIED', 'license is revoked', {
      details: { licenseId: claims.licenseId }
    })
  }

  if (opts.notBeforeWatermark !== undefined) {
    if (!Number.isSafeInteger(opts.notBeforeWatermark)) {
      throw new SelfImpulseError('INVALID_INPUT', 'notBeforeWatermark must be a safe integer')
    }
    if (claims.issuedAt < opts.notBeforeWatermark) {
      throw new SelfImpulseError(
        'POLICY_DENIED',
        'license predates the rollback watermark (stale license replay)',
        {
          details: {
            licenseId: claims.licenseId,
            issuedAt: claims.issuedAt,
            watermark: opts.notBeforeWatermark
          }
        }
      )
    }
  }

  return {
    claims,
    schemeId: parsed.schemeId,
    inGrace,
    remainingMs: claims.expiresAt - now,
    features: new Set(claims.features),
    verifiedAt: now
  }
}

// ---------------------------------------------------------------------------
// Feature gates
// ---------------------------------------------------------------------------

export function hasFeature(license: VerifiedLicense, feature: string): boolean {
  return license.features.has(feature)
}

export function requireFeature(license: VerifiedLicense, feature: string): void {
  if (!hasFeature(license, feature)) {
    throw new SelfImpulseError('POLICY_DENIED', 'feature is not licensed', {
      details: { feature, tier: license.claims.tier }
    })
  }
}

// ---------------------------------------------------------------------------
// Machine fingerprint - MAIN PROCESS ONLY (node:os); injectable for tests
// ---------------------------------------------------------------------------

export interface MachineSignals {
  readonly platform: string
  readonly arch: string
  readonly hostname: string
  readonly cpuModel: string
  readonly totalMemBytes: number
}

/**
 * Default signal set. Deliberately excludes MAC addresses and other churning
 * identifiers: they rotate on modern laptops and leak more than they bind.
 */
export function defaultMachineSignals(): MachineSignals {
  const cpus = os.cpus()
  return {
    platform: os.platform(),
    arch: os.arch(),
    hostname: os.hostname(),
    cpuModel: cpus[0]?.model ?? 'unknown-cpu',
    totalMemBytes: os.totalmem()
  }
}

function normalizeSignals(signals: MachineSignals): string {
  const cpu = signals.cpuModel.replace(/\s+/g, ' ').trim().toLowerCase()
  return [
    signals.platform,
    signals.arch,
    signals.hostname.trim().toLowerCase(),
    cpu,
    String(signals.totalMemBytes)
  ].join('|')
}

/** Stable short fingerprint (16 hex chars) over machine signals. */
export function machineFingerprint(
  signals: () => MachineSignals = defaultMachineSignals
): string {
  return toHex(domainHash('machine-fingerprint', utf8(normalizeSignals(signals())))).slice(0, 16)
}

/**
 * Weighted similarity in 0..1 across signal components, for hosts deciding
 * whether hardware drift warrants re-issuing a license. Identity-shaped
 * signals weigh little (platform/arch 0.1 each), machine-specific ones weigh
 * more (hostname/cpu 0.3 each, RAM 0.2).
 *
 * Deadlines still fail closed: `verifyLicense` compares exact fingerprints and
 * never fuzzy-matches. This is for the re-issue decision, on raw signals.
 */
export function fuzzySignalMatch(a: MachineSignals, b: MachineSignals): number {
  const cpu = (signals: MachineSignals): string =>
    signals.cpuModel.replace(/\s+/g, ' ').trim().toLowerCase()
  const host = (signals: MachineSignals): string => signals.hostname.trim().toLowerCase()
  const components: readonly (readonly [boolean, number])[] = [
    [a.platform === b.platform, 0.1],
    [a.arch === b.arch, 0.1],
    [host(a) === host(b), 0.3],
    [cpu(a) === cpu(b), 0.3],
    [a.totalMemBytes === b.totalMemBytes, 0.2]
  ]
  let score = 0
  for (const [matches, weight] of components) if (matches) score += weight
  return score
}

// ---------------------------------------------------------------------------
// Rollback watermark - monotonic highest issuedAt
// ---------------------------------------------------------------------------

export interface WatermarkPersistence {
  read(): number | null
  write(value: number): void
}

/** In-memory persistence; the host injects a file-backed store in production. */
export function memoryWatermarkPersistence(initial: number | null = null): WatermarkPersistence {
  let value = initial
  return {
    read: () => value,
    write: (next) => {
      value = next
    }
  }
}

export class RollbackWatermark {
  constructor(private readonly persistence: WatermarkPersistence = memoryWatermarkPersistence()) {}

  get current(): number {
    return this.persistence.read() ?? 0
  }

  /** Records an issuedAt, keeping the maximum. */
  noteIssuedAt(timestamp: number): number {
    if (!Number.isSafeInteger(timestamp)) {
      throw new SelfImpulseError('INVALID_INPUT', 'issuedAt must be a safe integer')
    }
    const current = this.current
    if (timestamp > current) {
      this.persistence.write(timestamp)
      return timestamp
    }
    return current
  }
}

// ---------------------------------------------------------------------------
// Revocation list - parsing only, the host owns the file
// ---------------------------------------------------------------------------

/**
 * Parses a revocation list: a JSON array of license ids, or newline/comma
 * separated ids. Deduplicated, non-empty ids only.
 */
export function parseRevocationList(text: string): string[] {
  const trimmed = text.trim()
  if (trimmed === '') return []
  let ids: string[]
  if (trimmed.startsWith('[')) {
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      throw new SelfImpulseError('STORAGE_CORRUPT', 'revocation list is not valid JSON')
    }
    if (!Array.isArray(parsed) || parsed.some((id) => typeof id !== 'string')) {
      throw new SelfImpulseError('STORAGE_CORRUPT', 'revocation list must be an array of strings')
    }
    ids = [...(parsed as string[])]
  } else {
    ids = trimmed
      .split(/[\n,]+/)
      .map((part) => part.trim())
      .filter((part) => part.length > 0)
  }
  return [...new Set(ids)].filter((id) => id.length > 0)
}

// ---------------------------------------------------------------------------
// Verified-license cache - wiped by the canary on any trip
// ---------------------------------------------------------------------------

const licenseCache = new Map<string, VerifiedLicense>()

/** Clears the in-memory verified-license cache. */
export function clearLicenseCache(): void {
  licenseCache.clear()
}

// Any canary trip anywhere in the process zeroes cached entitlements.
registerCacheWipe('antitamper.license-cache', clearLicenseCache)

export function cacheVerifiedLicense(license: VerifiedLicense): void {
  licenseCache.set(license.claims.licenseId, license)
}

export function getCachedLicense(licenseId: string): VerifiedLicense | undefined {
  return licenseCache.get(licenseId)
}

export function cachedLicenseCount(): number {
  return licenseCache.size
}
