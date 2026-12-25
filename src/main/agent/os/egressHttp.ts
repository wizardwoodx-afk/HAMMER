import { getHostOs } from './hostOs'
import { stripSensitiveTokens, type HttpVerb } from './zeroTrustKernel'
import { safeEgressFetch } from '../../selfimpulse/security/egressNet'

/**
 * Egress-guarded fetch for MCP HTTP transport.
 *
 * The vault/egress checks below are hostname-STRING policy: they see the name
 * the caller wrote, not the address it resolves to, and they cannot see a
 * redirect target's address at all. `safeEgressFetch` is the address-level
 * transport on top of them: it resolves once, classifies every answer against
 * the IANA special-purpose ranges (loopback, RFC1918, link-local/metadata,
 * mapped IPv6, …), pins the socket to the classified address, and re-vets
 * every hop. `maxRedirects: 0` means no redirect hop is ever fetched: a
 * redirect response is refused instead of followed, so no hop can skip the
 * vault/egress decisions made here.
 *
 * Loopback is refused: a local MCP server belongs on the stdio transport,
 * which spawns it directly; the HTTP transport exists for remote servers.
 */
export async function guardedFetch(
  inputUrl: string,
  init: RequestInit & { vault?: 'personal' | 'work'; tainted?: boolean } = {}
): Promise<Response> {
  const os = getHostOs()
  const vault = init.vault ?? os.mode.getActiveVault()
  const method = ((init.method || 'GET').toUpperCase() as HttpVerb)
  const parsed = new URL(inputUrl)

  if (!os.mode.isDomainAllowed(vault, parsed.hostname)) {
    os.ledger.append(vault, 'nhi:egress:01', `egress.blocked.domain:${parsed.hostname}`, [inputUrl])
    throw new Error(`Egress blocked by ${vault} vault policy for domain: ${parsed.hostname}`)
  }

  const verdict = os.egress.evaluate(method, inputUrl, init.tainted ? ['UNTRUSTED_WEB'] : ['USER_DIRECT'])
  if (!verdict.allowed) {
    os.ledger.append(vault, 'nhi:egress:01', `egress.blocked:${verdict.reason ?? 'policy'}`, [inputUrl])
    throw new Error(`Zero-Trust egress blocked (${method} ${parsed.hostname}): ${verdict.reason}`)
  }

  const headers = new Headers(init.headers)
  for (const [k, v] of headers.entries()) {
    if (v.includes('SURROGATE_')) {
      const m = v.match(/SURROGATE_[0-9a-f]{32}/)
      if (m) {
        const realSecret = os.surrogates.redeemAtBoundary(m[0], parsed.hostname, Date.now(), {
          verb: method,
          vault,
        })
        if (!realSecret) {
          throw new Error(`Surrogate token expired or scope mismatch for ${parsed.hostname}`)
        }
        headers.set(k, v.replace(m[0], realSecret))
      }
    }
  }

  // The pinned transport reads headers as a plain record (a `Headers`
  // instance has no enumerable entries), so flatten once here rather than
  // losing auth/content-type headers on the pinned path.
  const headerRecord: Record<string, string> = {}
  headers.forEach((value, key) => {
    headerRecord[key] = value
  })

  // `vault`/`tainted` are this wrapper's options, not fetch options.
  const { vault: _vault, tainted: _tainted, ...requestInit } = init
  return safeEgressFetch(inputUrl, { ...requestInit, method, headers: headerRecord, maxRedirects: 0 })
}

export function scrubForTelemetry(text: string): string {
  return stripSensitiveTokens(text)
}
