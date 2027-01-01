/**
 * The update gate: an unverified manifest must never produce an update
 * offer or a download URL. Regression coverage for the audit finding that
 * `updateAvailable`/`downloadUrl` were returned regardless of signature.
 */
import { generateKeyPairSync, sign } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkForUpdates } from './updater'

const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()

function manifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const version = '9.9.9'
  const downloadUrl = 'https://releases.example/SelfImpulse-Setup-9.9.9.exe'
  const body = {
    version,
    downloadUrl,
    // Canonical signed payload: the signature vouches for exactly these
    // fields, and the checker cross-verifies them against the top level.
    payload: JSON.stringify({ version, downloadUrl, channel: 'stable' }),
    ...overrides
  }
  return body
}

function stubFetch(body: Record<string, unknown>): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => body
    }))
  )
}

function signPayload(payload: string): string {
  return sign(null, Buffer.from(payload, 'utf8'), privateKey).toString('hex')
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('checkForUpdates signature gate', () => {
  it('offers the update only when the signature verifies against the pinned key', async () => {
    const body = manifest()
    body.signatureHex = signPayload(String(body.payload))
    stubFetch(body)
    const result = await checkForUpdates({
      currentVersion: '0.3.0',
      pinnedPublicKeyPem: publicPem
    })
    expect(result.verified).toBe(true)
    expect(result.updateAvailable).toBe(true)
    expect(result.downloadUrl).toBe(body.downloadUrl)
  })

  it('returns no offer and no URL when the signature is invalid', async () => {
    stubFetch(manifest({ signatureHex: '00'.repeat(64) }))
    const result = await checkForUpdates({
      currentVersion: '0.3.0',
      pinnedPublicKeyPem: publicPem
    })
    expect(result.verified).toBe(false)
    expect(result.updateAvailable).toBe(false)
    expect(result.downloadUrl).toBeNull()
  })

  it('refuses a replayed signature paired with a bumped version or swapped URL', async () => {
    // One honestly-signed payload for 9.9.9, replayed against a forged offer.
    const honest = manifest()
    const signatureHex = signPayload(String(honest.payload))
    stubFetch({
      ...honest,
      version: '999.0.0',
      downloadUrl: 'https://evil.example/payload.exe',
      signatureHex
    })
    const result = await checkForUpdates({
      currentVersion: '0.3.0',
      pinnedPublicKeyPem: publicPem
    })
    expect(result.verified).toBe(false)
    expect(result.updateAvailable).toBe(false)
    expect(result.downloadUrl).toBeNull()
  })

  it('refuses a non-JSON payload even when its signature is valid', async () => {
    const body = manifest({ payload: 'release-payload' })
    body.signatureHex = signPayload('release-payload')
    stubFetch(body)
    const result = await checkForUpdates({
      currentVersion: '0.3.0',
      pinnedPublicKeyPem: publicPem
    })
    expect(result.verified).toBe(false)
    expect(result.updateAvailable).toBe(false)
    expect(result.downloadUrl).toBeNull()
  })

  it('fails closed with no pinned key, even for a well-formed manifest', async () => {
    const body = manifest()
    body.signatureHex = signPayload(String(body.payload))
    stubFetch(body)
    const result = await checkForUpdates({ currentVersion: '0.3.0' })
    expect(result.verified).toBe(false)
    expect(result.updateAvailable).toBe(false)
    expect(result.downloadUrl).toBeNull()
  })
})
