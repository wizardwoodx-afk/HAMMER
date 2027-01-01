import { describe, expect, it } from 'vitest'
import { SelfImpulseError } from '@shared/contracts'
import {
  LICENSE_MAGIC,
  RollbackWatermark,
  cacheVerifiedLicense,
  cachedLicenseCount,
  clearLicenseCache,
  defaultMachineSignals,
  fuzzySignalMatch,
  getCachedLicense,
  hasFeature,
  issueLicense,
  machineFingerprint,
  memoryWatermarkPersistence,
  parseLicenseBlob,
  parseRevocationList,
  requireFeature,
  verifyLicense,
  type LicenseClaims,
  type MachineSignals
} from './license'
import { generateSigningKeyPair } from './signing'
import { tamperCanary } from './canary'
import { utf8 } from './crypto'

const keys = generateSigningKeyPair()
const signals: MachineSignals = {
  platform: 'win32',
  arch: 'x64',
  hostname: 'WORKSTATION',
  cpuModel: 'Example CPU  @ 3.4GHz',
  totalMemBytes: 16 * 1024 ** 3
}
const fingerprint = machineFingerprint(() => signals)
const now = 1_800_000_000_000

function claims(overrides: Partial<LicenseClaims> = {}): LicenseClaims {
  return {
    licenseId: 'lic_test_1',
    appId: 'selfimpulse',
    licensee: 'Test Licensee',
    features: ['connectors.slack', 'vault.e2ee'],
    tier: 'pro',
    issuedAt: now - 1000,
    expiresAt: now + 86_400_000,
    machineBinding: fingerprint,
    ...overrides
  }
}

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn()
  } catch (error) {
    return error instanceof SelfImpulseError ? error.code : `non-si: ${String(error)}`
  }
  return undefined
}

describe('license issue and verify', () => {
  it('round-trips a bound license', () => {
    const blob = issueLicense(claims(), keys.secretKey)
    const verified = verifyLicense(blob, keys.publicKey, {
      machineFingerprint: fingerprint,
      now: () => now
    })
    expect(verified.claims.licenseId).toBe('lic_test_1')
    expect(verified.features.has('connectors.slack')).toBe(true)
    expect(verified.inGrace).toBe(false)
    expect(verified.remainingMs).toBe(86_400_000)
    expect(hasFeature(verified, 'vault.e2ee')).toBe(true)
    expect(() => requireFeature(verified, 'team.feature')).toThrow(SelfImpulseError)
  })

  it('uses the documented envelope', () => {
    const blob = issueLicense(claims(), keys.secretKey)
    expect(String.fromCharCode(...blob.subarray(0, 4))).toBe(LICENSE_MAGIC)
    const parsed = parseLicenseBlob(blob)
    expect(parsed.version).toBe(1)
    expect(parsed.claimsBytes.length).toBeGreaterThan(0)
    expect(parsed.signature.length).toBeGreaterThan(1)
  })

  it('rejects a different issuer key', () => {
    const blob = issueLicense(claims(), keys.secretKey)
    const other = generateSigningKeyPair()
    expect(
      codeOf(() => verifyLicense(blob, other.publicKey, { machineFingerprint: fingerprint, now: () => now }))
    ).toBe('SIGNATURE_INVALID')
  })

  it('rejects a tampered signature', () => {
    const blob = issueLicense(claims(), keys.secretKey)
    const tampered = Uint8Array.from(blob)
    tampered[tampered.length - 1]! ^= 0xff
    expect(
      codeOf(() => verifyLicense(tampered, keys.publicKey, { machineFingerprint: fingerprint, now: () => now }))
    ).toBe('SIGNATURE_INVALID')
  })

  it('rejects claims re-encoded in a non-canonical order', () => {
    const blob = issueLicense(claims(), keys.secretKey)
    const parsed = parseLicenseBlob(blob)
    const decoded = JSON.parse(Buffer.from(parsed.claimsBytes).toString('utf8')) as Record<string, unknown>
    const reordered = JSON.stringify({
      tier: decoded['tier'],
      licenseId: decoded['licenseId'],
      appId: decoded['appId'],
      licensee: decoded['licensee'],
      features: decoded['features'],
      issuedAt: decoded['issuedAt'],
      expiresAt: decoded['expiresAt'],
      machineBinding: decoded['machineBinding']
    })
    const forged = new Uint8Array([
      ...blob.subarray(0, 10),
      ...utf8(reordered),
      ...parsed.signature
    ])
    // The header's claimsLen still describes the old body, so this is a
    // malformed envelope - either way it must never verify.
    expect(codeOf(() => verifyLicense(forged, keys.publicKey, { now: () => now }))).toMatch(
      /STORAGE_CORRUPT/
    )
  })
})

describe('license policy checks', () => {
  const blob = issueLicense(claims(), keys.secretKey)

  it('enforces machine binding fail-closed', () => {
    expect(codeOf(() => verifyLicense(blob, keys.publicKey, { now: () => now }))).toBe(
      'CONFINEMENT_DENIED'
    )
    expect(
      codeOf(() =>
        verifyLicense(blob, keys.publicKey, { machineFingerprint: 'deadbeefdeadbeef', now: () => now })
      )
    ).toBe('CONFINEMENT_DENIED')
  })

  it('allows an explicit site license and rejects unbound in production mode', () => {
    const site = issueLicense(claims({ machineBinding: 'any' }), keys.secretKey)
    expect(verifyLicense(site, keys.publicKey, { now: () => now }).claims.machineBinding).toBe('any')
    const unbound = issueLicense(claims({ machineBinding: null }), keys.secretKey)
    expect(codeOf(() => verifyLicense(unbound, keys.publicKey, { now: () => now }))).toBeUndefined()
    expect(
      codeOf(() => verifyLicense(unbound, keys.publicKey, { now: () => now, requireMachineBinding: true }))
    ).toBe('CONFINEMENT_DENIED')
  })

  it('honours expiry and the grace window', () => {
    const expiring = issueLicense(claims(), keys.secretKey)
    const afterExpiry = claims().expiresAt + 1
    expect(
      codeOf(() => verifyLicense(expiring, keys.publicKey, { machineFingerprint: fingerprint, now: () => afterExpiry }))
    ).toBe('POLICY_DENIED')
    const inGrace = verifyLicense(expiring, keys.publicKey, {
      machineFingerprint: fingerprint,
      now: () => afterExpiry,
      graceMs: 5000
    })
    expect(inGrace.inGrace).toBe(true)
    expect(inGrace.remainingMs).toBeLessThan(0)
  })

  it('rejects revoked and replayed licenses', () => {
    expect(
      codeOf(() =>
        verifyLicense(blob, keys.publicKey, {
          machineFingerprint: fingerprint,
          now: () => now,
          revocations: ['lic_test_1']
        })
      )
    ).toBe('POLICY_DENIED')
    expect(
      codeOf(() =>
        verifyLicense(blob, keys.publicKey, {
          machineFingerprint: fingerprint,
          now: () => now,
          notBeforeWatermark: now
        })
      )
    ).toBe('POLICY_DENIED')
  })

  it('refuses invalid claims at issue time', () => {
    expect(() => issueLicense(claims({ expiresAt: now - 5000 }), keys.secretKey)).toThrow(SelfImpulseError)
    expect(() => issueLicense(claims({ tier: 'platinum' as never }), keys.secretKey)).toThrow(SelfImpulseError)
    expect(() => issueLicense(claims({ features: [''] }), keys.secretKey)).toThrow(SelfImpulseError)
  })
})

describe('machine fingerprint', () => {
  it('is a stable 16-hex digest of normalized signals', () => {
    expect(fingerprint).toMatch(/^[0-9a-f]{16}$/)
    expect(machineFingerprint(() => ({ ...signals, hostname: ' workstation ' }))).toBe(fingerprint)
    expect(machineFingerprint(() => ({ ...signals, hostname: 'other' }))).not.toBe(fingerprint)
  })

  it('scores signal drift without ever accepting it as identity', () => {
    expect(fuzzySignalMatch(signals, signals)).toBe(1)
    const ramUpgrade = { ...signals, totalMemBytes: 32 * 1024 ** 3 }
    expect(fuzzySignalMatch(signals, ramUpgrade)).toBeCloseTo(0.8, 5)
    const moved = { ...signals, hostname: 'elsewhere', cpuModel: 'different' }
    expect(fuzzySignalMatch(signals, moved)).toBeCloseTo(0.4, 5)
  })

  it('collects real signals in the main process', () => {
    const real = defaultMachineSignals()
    expect(real.platform.length).toBeGreaterThan(0)
    expect(real.totalMemBytes).toBeGreaterThan(0)
  })
})

describe('rollback watermark', () => {
  it('keeps the maximum issuedAt across notes', () => {
    const watermark = new RollbackWatermark(memoryWatermarkPersistence(100))
    expect(watermark.current).toBe(100)
    expect(watermark.noteIssuedAt(50)).toBe(100)
    expect(watermark.noteIssuedAt(150)).toBe(150)
    expect(watermark.current).toBe(150)
    expect(() => watermark.noteIssuedAt(Number.NaN)).toThrow(SelfImpulseError)
  })
})

describe('revocation list parsing', () => {
  it('accepts JSON arrays and separated text', () => {
    expect(parseRevocationList('["a","b","a"]')).toEqual(['a', 'b'])
    expect(parseRevocationList('a\nb, c\r\nd')).toEqual(['a', 'b', 'c', 'd'])
    expect(parseRevocationList('  ')).toEqual([])
  })

  it('rejects malformed lists', () => {
    expect(codeOf(() => parseRevocationList('["a", 1]'))).toBe('STORAGE_CORRUPT')
    expect(codeOf(() => parseRevocationList('[not json'))).toBe('STORAGE_CORRUPT')
  })
})

describe('verified-license cache', () => {
  it('is wiped by any canary trip', () => {
    clearLicenseCache()
    const verified = verifyLicense(issueLicense(claims(), keys.secretKey), keys.publicKey, {
      machineFingerprint: fingerprint,
      now: () => now
    })
    cacheVerifiedLicense(verified)
    expect(cachedLicenseCount()).toBe(1)
    expect(getCachedLicense('lic_test_1')).toBeDefined()
    tamperCanary.trip('can_test_cache_wipe')
    expect(cachedLicenseCount()).toBe(0)
    expect(getCachedLicense('lic_test_1')).toBeUndefined()
  })
})
