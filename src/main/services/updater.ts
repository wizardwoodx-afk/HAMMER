/**
 * Verifiable update channel (audit H3).
 *
 * Local-first: never phones home in the background. Only runs when the
 * Principal explicitly triggers an update check. Verifies the signed
 * release manifest over HTTPS before reporting an available update.
 */
import { createPublicKey, verify } from 'node:crypto'

export interface UpdateCheckResult {
  currentVersion: string
  latestVersion: string | null
  updateAvailable: boolean
  channel: 'stable' | 'manual'
  downloadUrl: string | null
  verified: boolean
  checkedAt: string
  error?: string
}

const DEFAULT_MANIFEST_URL = 'https://releases.selfimpulse.org/release-manifest.json'

/**
 * Compare semver strings (major.minor.patch). Returns >0 if a > b.
 */
export function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0)
  const pb = b.replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

export function verifyManifestSignature(
  payload: string,
  signatureHex: string,
  publicKeyPem: string
): boolean {
  try {
    const key = createPublicKey(publicKeyPem)
    return verify(null, Buffer.from(payload, 'utf8'), key, Buffer.from(signatureHex, 'hex'))
  } catch {
    return false
  }
}

export async function checkForUpdates(opts: {
  currentVersion: string
  manifestUrl?: string
  pinnedPublicKeyPem?: string
}): Promise<UpdateCheckResult> {
  const checkedAt = new Date().toISOString()
  const manifestUrl = opts.manifestUrl ?? DEFAULT_MANIFEST_URL

  /* The pinning key must ship WITH the app (in its resources), never be
   * read from a user-writable config dir: anyone who can write there could
   * plant their own key and "verify" their own manifest. No key ⇒ nothing
   * is verified ⇒ no update is ever offered (fail closed below). */
  const pinnedKey = opts.pinnedPublicKeyPem

  try {
    if (!manifestUrl.startsWith('https://')) {
      throw new Error('Update manifest URL must use HTTPS')
    }
    const res = await fetch(manifestUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8000)
    })
    if (!res.ok) {
      return {
        currentVersion: opts.currentVersion,
        latestVersion: null,
        updateAvailable: false,
        channel: 'manual',
        downloadUrl: null,
        verified: false,
        checkedAt,
        error: `Update server returned HTTP ${res.status}`
      }
    }
    const data = (await res.json()) as {
      version?: string
      downloadUrl?: string
      signatureHex?: string
      payload?: string
    }
    const latestVersion = typeof data.version === 'string' ? data.version : null
    const downloadUrl =
      typeof data.downloadUrl === 'string' && data.downloadUrl.startsWith('https://')
        ? data.downloadUrl
        : null
    /* The signature must vouch for the exact offer being made. The signed
       payload is canonical JSON {version, downloadUrl, channel?} and every
       field is cross-checked against the top-level manifest fields —
       otherwise anyone replaying one old valid (payload, signature) pair
       could pair it with version "999.0.0" and an arbitrary download URL.
       A payload that does not parse, or whose fields disagree, is treated
       as unverified (fail closed, no offer, no URL). */
    const payloadBound = ((): boolean => {
      if (!data.payload || !latestVersion || !downloadUrl) return false
      try {
        const parsed = JSON.parse(data.payload) as {
          version?: unknown
          downloadUrl?: unknown
          channel?: unknown
        }
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return false
        if (parsed.version !== latestVersion || parsed.downloadUrl !== downloadUrl) return false
        if (parsed.channel !== undefined && parsed.channel !== 'stable') return false
        return true
      } catch {
        return false
      }
    })()
    const verified =
      payloadBound &&
      Boolean(pinnedKey && data.payload && data.signatureHex) &&
      verifyManifestSignature(data.payload!, data.signatureHex!, pinnedKey!)
    const updateAvailable = Boolean(
      verified && latestVersion && compareSemver(latestVersion, opts.currentVersion) > 0
    )

    return {
      currentVersion: opts.currentVersion,
      latestVersion,
      updateAvailable,
      channel: 'stable',
      downloadUrl: verified ? downloadUrl : null,
      verified,
      checkedAt,
      ...(verified
        ? {}
        : { error: 'Update manifest signature could not be verified; no update will be offered.' })
    }
  } catch (err) {
    return {
      currentVersion: opts.currentVersion,
      latestVersion: null,
      updateAvailable: false,
      channel: 'manual',
      downloadUrl: null,
      verified: false,
      checkedAt,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}
