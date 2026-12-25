/**
 * SelfImpulse — SSRF guard.
 *
 * Every outbound HTTP(S) request a coworker initiates — provider calls,
 * MCP HTTP transports, web fetches, webhook deliveries — must pass
 * {@link assertPublicUrl} first. The guard:
 *
 * 1. Parses the URL with the WHATWG parser (which also converts IDN
 *    hostnames to punycode) and rejects every scheme except `http`/`https`.
 * 2. Recognizes IP literals — IPv4 and IPv6, bracketed, with zone ids,
 *    and in the exotic integer/octal/hex notations `inet_aton` accepts
 *    (`http://2130706433/` is 127.0.0.1 and is blocked as such).
 * 3. Resolves hostnames through the real DNS resolver and checks *every*
 *    returned address against the blocklist, so a hostname that answers
 *    with one public and one link-local address is rejected.
 * 4. Blocks private, loopback, link-local (including cloud metadata
 *    169.254.169.254), unique-local, CGNAT, multicast, reserved and
 *    documentation ranges in both address families, plus IPv4 embedded in
 *    IPv6 (mapped, NAT64, compatible) forms.
 *
 * **Redirect safety.** A URL that passes today is only verified *for that
 * URL*. Consumers must re-run the guard for every redirect hop — `3xx`
 * targets are attacker-controllable and are the classic post-check SSRF
 * vector — and, because DNS answers can change between the check and the
 * connect (rebinding), high-risk call sites should connect to the pinned
 * address returned at check time. The verdict cache below exists to keep
 * repeated checks cheap, not to make a stale verdict permanent: entries
 * expire after {@link SSRF_CACHE_TTL_MS} and negative verdicts are cached
 * too, so a rebinding attempt at least cannot flap per request.
 *
 * `allowHosts` is an explicit per-call-site trust list (exact hosts or
 * `*.domain` wildcards) and short-circuits all address checks;
 * `allowPrivateRanges: true` is the local-development escape hatch that
 * permits private/loopback targets while every other rule still applies.
 */

import { lookup as dnsLookup } from 'node:dns/promises'
import { isValidAddress, parseAddress } from '../ciphercore/netaddr'
import { SelfImpulseError } from '@shared/contracts'

/** Options for {@link assertPublicUrl}. */
export interface AssertPublicUrlOptions {
  /**
   * Hosts exempt from address checks: exact match (case-insensitive,
   * trailing dot ignored) or `*.suffix` wildcards matching subdomains at
   * any depth below `suffix`. `http://127.0.0.1/` with
   * `allowHosts: ['127.0.0.1']` passes; scheme validation still applies.
   */
  allowHosts?: string[]
  /**
   * Permit private, loopback, link-local and CGNAT targets (local
   * development against `localhost`-bound services). Non-http(s) schemes,
   * unparseable URLs and DNS failures are still rejected.
   */
  allowPrivateRanges?: boolean
}

/**
 * TTL for cached DNS verdicts. Re-resolution after expiry is what bounds
 * the window in which a rebinding attack can change an answer.
 *
 * @internal — exported for tests and diagnostics.
 */
export const SSRF_CACHE_TTL_MS = 30_000

/** Maximum cached hostnames before the cache resets (verdicts are cheap to recompute). */
const CACHE_MAX_ENTRIES = 1024

/**
 * One blocked IPv4 range, expressed as a CIDR and a machine reason that
 * travels in error details.
 */
export interface BlockedRange {
  readonly cidr: string
  readonly reason: string
}

/**
 * IPv4 ranges refused by the guard. `0/8` ("this network"), RFC 1918
 * private space, CGNAT 100.64/10, loopback 127/8, link-local 169.254/16
 * (which contains the cloud metadata addresses), IETF special-purpose,
 * documentation, benchmarking, multicast and reserved space.
 */
export const BLOCKED_IPV4_RANGES: readonly BlockedRange[] = [
  { cidr: '0.0.0.0/8', reason: 'unspecified' },
  { cidr: '10.0.0.0/8', reason: 'private' },
  { cidr: '100.64.0.0/10', reason: 'cgnat' },
  { cidr: '127.0.0.0/8', reason: 'loopback' },
  { cidr: '169.254.0.0/16', reason: 'link-local' },
  { cidr: '172.16.0.0/12', reason: 'private' },
  { cidr: '192.0.0.0/24', reason: 'ietf-special' },
  { cidr: '192.0.2.0/24', reason: 'documentation' },
  { cidr: '192.168.0.0/16', reason: 'private' },
  { cidr: '198.18.0.0/15', reason: 'benchmarking' },
  { cidr: '198.51.100.0/24', reason: 'documentation' },
  { cidr: '203.0.113.0/24', reason: 'documentation' },
  { cidr: '224.0.0.0/4', reason: 'multicast' },
  { cidr: '240.0.0.0/4', reason: 'reserved' }
]

/**
 * IPv6 ranges refused by the guard: unspecified, loopback, NAT64 well-known
 * prefix, discard-only, Teredo, documentation, unique-local (`fc00::/7`,
 * which covers `fd…` generated-local addresses), link-local and multicast.
 * IPv4-mapped (`::ffff:0:0/96`) addresses are unwrapped and checked as IPv4.
 */
export const BLOCKED_IPV6_RANGES: readonly BlockedRange[] = [
  { cidr: '::/128', reason: 'unspecified' },
  { cidr: '::1/128', reason: 'loopback' },
  { cidr: '64:ff9b::/96', reason: 'nat64' },
  { cidr: '100::/64', reason: 'discard-only' },
  { cidr: '2001::/32', reason: 'teredo' },
  { cidr: '2001:db8::/32', reason: 'documentation' },
  { cidr: 'fc00::/7', reason: 'unique-local' },
  { cidr: 'fe80::/10', reason: 'link-local' },
  { cidr: 'ff00::/8', reason: 'multicast' }
]

/**
 * Normalize and validate a target URL before any network activity.
 *
 * Rejects with `SelfImpulseError('SSRF_BLOCKED')` — never with a bare
 * TypeError — for: unparseable URLs, non-http(s) schemes, empty hosts,
 * IP literals inside blocked ranges, and hostnames that resolve (fully or
 * partially) to blocked addresses. Resolves without error when the target
 * is public.
 *
 * The raw URL is deliberately excluded from error details (it may embed
 * credentials); only the hostname, offending address and reason travel.
 */
export async function assertPublicUrl(
  url: string,
  opts: AssertPublicUrlOptions = {}
): Promise<void> {
  if (typeof url !== 'string' || url.length === 0) {
    throw ssrfBlocked('invalid-url', {})
  }
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw ssrfBlocked('invalid-url', {})
  }

  const scheme = parsed.protocol.toLowerCase()
  if (scheme !== 'http:' && scheme !== 'https:') {
    throw ssrfBlocked('scheme-not-allowed', { scheme: parsed.protocol })
  }

  const host = normalizeHost(parsed.hostname)
  if (host.length === 0) {
    throw ssrfBlocked('empty-host', {})
  }

  if (isHostAllowed(host, opts.allowHosts ?? [])) {
    return
  }

  const literal = parseIpLiteral(host)
  if (literal !== null) {
    const verdict = verdictForAddress(literal)
    if (verdict.blocked && opts.allowPrivateRanges !== true) {
      throw ssrfBlocked(verdict.reason ?? 'blocked-range', { hostname: host, address: literal.display ?? host })
    }
    return
  }

  const resolution = await resolveHost(host)
  if (resolution.blocked.length > 0 && opts.allowPrivateRanges !== true) {
    throw ssrfBlocked(resolution.blocked[0].reason, {
      hostname: host,
      address: resolution.blocked[0].address ?? host,
      blockedCount: resolution.blocked.length,
      addressCount: resolution.addresses.length
    })
  }
}

/**
 * Drop the cached DNS verdicts. Tests use this to force re-resolution;
 * production code never needs it.
 *
 * @internal
 */
export function clearSsrfCache(): void {
  cache.clear()
}

// ---------------------------------------------------------------------------
// IP literal handling
// ---------------------------------------------------------------------------

/** Parsed IP address in a uniform shape, plus a display string for errors. */
interface IpAddress {
  kind: 'ipv4' | 'ipv6'
  value: bigint
  parts: number[]
  display: string
}

/**
 * Parse a host string as an IP literal, or return null when it is a
 * hostname. Bracketed IPv6 (`[::1]` from `URL.hostname`), zone ids
 * (`fe80::1%eth0`) and the `inet_aton` integer notations (`2130706433`,
 * `0x7f000001`, `0177.0.0.1`, `127.1`) are all recognized. Bare-hex words
 * without a `0x` prefix are deliberately treated as DNS names, matching
 * the common case (real hex-literal URLs always use `0x`).
 */
function parseIpLiteral(host: string): IpAddress | null {
  let h = host.trim().toLowerCase()
  if (h.length >= 2 && h.startsWith('[') && h.endsWith(']')) {
    h = h.slice(1, -1)
  }
  const zone = h.indexOf('%')
  if (zone !== -1) h = h.slice(0, zone)
  if (h.length === 0) return null

  if (isValidAddress(h)) {
    try {
      return fromNetaddr(parseAddress(h))
    } catch {
      // valid per the checker but not parseable: fall through to numeric forms.
    }
  }

  const expanded = inetAtonForm(h)
  if (expanded !== null && isValidAddress(expanded)) {
    try {
      return fromNetaddr(parseAddress(expanded))
    } catch {
      return null
    }
  }
  return null
}

/**
 * Convert ciphercore's canonical address (16 bytes, IPv4 in the last four)
 * into this module's structural view.
 */
function fromNetaddr(addr: { kind: 'ipv4' | 'ipv6'; text: string; bytes: Uint8Array }): IpAddress {
  if (addr.kind === 'ipv4') {
    const octets = Array.from(addr.bytes.subarray(12))
    return { kind: 'ipv4', parts: octets, value: ipv4ToBigInt(octets), display: addr.text }
  }
  const parts: number[] = []
  for (let i = 0; i < 8; i++) parts.push((addr.bytes[i * 2]! << 8) | addr.bytes[i * 2 + 1]!)
  return { kind: 'ipv6', parts, value: ipv6ToBigInt(parts), display: addr.text }
}

function ipv4ToBigInt(octets: readonly number[]): bigint {
  return (BigInt(octets[0]) << 24n) | (BigInt(octets[1]) << 16n) | (BigInt(octets[2]) << 8n) | BigInt(octets[3])
}

function ipv6ToBigInt(parts: readonly number[]): bigint {
  let v = 0n
  for (let i = 0; i < 8; i++) v = (v << 16n) | BigInt(parts[i])
  return v
}

/**
 * `inet_aton(3)`-compatible numeric forms: 1–4 segments of decimal, `0x`
 * hex, or leading-zero octal; every non-final segment must fit a byte and
 * the final one may absorb the remaining bytes (`1.1` → `1.0.0.1`).
 * Returns the dotted-quad string, or null when the host is not numeric.
 */
function inetAtonForm(host: string): string | null {
  if (!/^[0-9xX.]+$/.test(host)) return null
  const segments = host.split('.')
  if (segments.length === 0 || segments.length > 4) return null

  const values: number[] = []
  for (const seg of segments) {
    if (seg.length === 0) return null
    let v: number
    if (/^0[xX][0-9a-fA-F]+$/.test(seg)) v = parseInt(seg.slice(2), 16)
    else if (/^0[0-7]+$/.test(seg)) v = parseInt(seg.slice(1), 8)
    else if (/^[0-9]+$/.test(seg)) v = parseInt(seg, 10)
    else return null
    if (!Number.isSafeInteger(v) || v < 0) return null
    values.push(v)
  }

  const last = values.length - 1
  for (let i = 0; i < last; i++) {
    if (values[i] > 0xff) return null
  }
  const remainingBytes = 4 - last // bytes the final segment may occupy
  if (values[last] >= 256 ** remainingBytes) return null

  let address = values[last]
  for (let i = 0; i < last; i++) {
    address += values[i] * 2 ** (8 * (3 - i))
  }
  return [24, 16, 8, 0].map((shift) => Math.floor(address / 2 ** shift) % 256).join('.')
}

// ---------------------------------------------------------------------------
// Range verdicts
// ---------------------------------------------------------------------------

interface ComputedRange {
  lo: bigint
  hi: bigint
  reason: string
}

const BLOCKED_V4: readonly ComputedRange[] = BLOCKED_IPV4_RANGES.map((r) => ({
  ...r,
  ...cidrToRange(r.cidr, 32)
}))
const BLOCKED_V6: readonly ComputedRange[] = BLOCKED_IPV6_RANGES.map((r) => ({
  ...r,
  ...cidrToRange(r.cidr, 128)
}))

function cidrToRange(cidr: string, totalBits: number): { lo: bigint; hi: bigint } {
  const [base, prefixText] = cidr.split('/')
  const prefix = Number(prefixText)
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > totalBits) {
    throw new SelfImpulseError('INTERNAL', `assertPublicUrl: malformed blocked range ${cidr}`)
  }
  const literal = parseIpLiteral(base)
  if (literal === null || (literal.kind === 'ipv4') !== (totalBits === 32)) {
    throw new SelfImpulseError('INTERNAL', `assertPublicUrl: blocked range base is not an address: ${cidr}`)
  }
  const lo = literal.value
  const hostBits = BigInt(totalBits - prefix)
  return { lo, hi: lo | ((1n << hostBits) - 1n) }
}

/**
 * Range verdict for one address, including the IPv4-in-IPv6 unwrapping
 * (mapped `::ffff:a.b.c.d`, NAT64 `64:ff9b::/96`, deprecated compatible
 * `::a.b.c.d`) so tunneled forms cannot smuggle a blocked IPv4 through.
 */
function verdictForAddress(ip: IpAddress): { blocked: boolean; reason: string | null } {
  if (ip.kind === 'ipv4') {
    for (const range of BLOCKED_V4) {
      if (ip.value >= range.lo && ip.value <= range.hi) {
        return { blocked: true, reason: range.reason }
      }
    }
    return { blocked: false, reason: null }
  }

  for (const range of BLOCKED_V6) {
    if (ip.value >= range.lo && ip.value <= range.hi) {
      return { blocked: true, reason: range.reason }
    }
  }
  const embedded = embeddedIpv4(ip.parts)
  if (embedded !== null) {
    const inner = verdictForAddress(embedded)
    if (inner.blocked) {
      return { blocked: true, reason: `${embeddedFormName(ip.parts)}:${inner.reason}` }
    }
  }
  return { blocked: false, reason: null }
}

/** Rebuild the IPv4 address embedded in an IPv6 form, when there is one. */
function embeddedIpv4(parts: readonly number[]): IpAddress | null {
  // ::ffff:a.b.c.d — IPv4-mapped (parts[0..4] zero, parts[5] = 0xffff).
  if (parts[0] === 0 && parts[1] === 0 && parts[2] === 0 && parts[3] === 0 && parts[4] === 0 && parts[5] === 0xffff) {
    const octets = [(parts[6] >> 8) & 0xff, parts[6] & 0xff, (parts[7] >> 8) & 0xff, parts[7] & 0xff]
    return { kind: 'ipv4', parts: octets, value: ipv4ToBigInt(octets), display: `::ffff:${octets.join('.')}` }
  }
  // 64:ff9b::a.b.c.d — well-known NAT64 prefix.
  if (parts[0] === 0x64 && parts[1] === 0xff9b && parts[2] === 0 && parts[3] === 0 && parts[4] === 0 && parts[5] === 0) {
    const octets = [(parts[6] >> 8) & 0xff, parts[6] & 0xff, (parts[7] >> 8) & 0xff, parts[7] & 0xff]
    return { kind: 'ipv4', parts: octets, value: ipv4ToBigInt(octets), display: `64:ff9b::${octets.join('.')}` }
  }
  // ::a.b.c.d — deprecated IPv4-compatible (all zero but the last 32 bits).
  if (parts[0] === 0 && parts[1] === 0 && parts[2] === 0 && parts[3] === 0 && parts[4] === 0 && parts[5] === 0 && (parts[6] !== 0 || parts[7] !== 0)) {
    const octets = [(parts[6] >> 8) & 0xff, parts[6] & 0xff, (parts[7] >> 8) & 0xff, parts[7] & 0xff]
    return { kind: 'ipv4', parts: octets, value: ipv4ToBigInt(octets), display: `::${octets.join('.')}` }
  }
  // 2002:a.b.c.d::/48 — 6to4, which tunnels to the embedded IPv4 gateway.
  if (parts[0] === 0x2002) {
    const octets = [(parts[1] >> 8) & 0xff, parts[1] & 0xff, (parts[2] >> 8) & 0xff, parts[2] & 0xff]
    return { kind: 'ipv4', parts: octets, value: ipv4ToBigInt(octets), display: `2002:${octets.join('.')}::` }
  }
  // ::ffff:0:a.b.c.d — IPv4-translated (SIIT), the other 96-bit translation prefix.
  if (parts[0] === 0 && parts[1] === 0 && parts[2] === 0 && parts[3] === 0 && parts[4] === 0xffff && parts[5] === 0) {
    const octets = [(parts[6] >> 8) & 0xff, parts[6] & 0xff, (parts[7] >> 8) & 0xff, parts[7] & 0xff]
    return { kind: 'ipv4', parts: octets, value: ipv4ToBigInt(octets), display: `::ffff:0:${octets.join('.')}` }
  }
  return null
}

function embeddedFormName(parts: readonly number[]): string {
  if (parts[5] === 0xffff) return 'ipv4-mapped'
  if (parts[0] === 0x64 && parts[1] === 0xff9b) return 'nat64'
  if (parts[0] === 0x2002) return 'six-to-four'
  if (parts[4] === 0xffff) return 'ipv4-translated'
  return 'ipv4-compatible'
}

// ---------------------------------------------------------------------------
// DNS resolution and verdict cache
// ---------------------------------------------------------------------------

interface CachedResolution {
  /** Every address the resolver returned, in answer order. */
  addresses: string[]
  /** The blocked ones with reasons; empty when all addresses are public. */
  blocked: { address: string; reason: string }[]
  expiresAt: number
}

const cache = new Map<string, CachedResolution>()

async function resolveHost(host: string): Promise<CachedResolution> {
  const key = host.toLowerCase()
  const cached = cache.get(key)
  if (cached !== undefined && cached.expiresAt > Date.now()) {
    return cached
  }

  let addresses: string[]
  try {
    // family unspecified → both A and AAAA records; `all` → every answer,
    // so a mixed public/private answer cannot slip through on ordering.
    const records = await dnsLookup(host, { all: true, verbatim: true })
    addresses = records.map((r) => r.address)
  } catch (e) {
    // A hostname that cannot be resolved cannot be verified as safe.
    const detail = e instanceof Error ? e.message : String(e)
    throw ssrfBlocked('dns-resolution-failed', { hostname: host, detail })
  }
  if (addresses.length === 0) {
    throw ssrfBlocked('dns-empty-answer', { hostname: host })
  }

  const blocked: { address: string; reason: string }[] = []
  for (const address of addresses) {
    const literal = parseIpLiteral(address)
    if (literal === null) {
      // The resolver returned something that is not an IP literal — treat
      // as an unanswerable target rather than guessing.
      throw ssrfBlocked('unparseable-resolved-address', { hostname: host, address })
    }
    const verdict = verdictForAddress(literal)
    if (verdict.blocked && verdict.reason !== null) {
      blocked.push({ address, reason: verdict.reason })
    }
  }

  const resolution: CachedResolution = {
    addresses,
    blocked,
    expiresAt: Date.now() + SSRF_CACHE_TTL_MS
  }
  if (cache.size >= CACHE_MAX_ENTRIES) {
    cache.clear()
  }
  cache.set(key, resolution)
  return resolution
}

// ---------------------------------------------------------------------------
// Host normalization and the explicit allowlist
// ---------------------------------------------------------------------------

/** Lowercase, strip IPv6 brackets and any trailing dot from a URL hostname. */
function normalizeHost(hostname: string): string {
  let h = hostname.toLowerCase()
  if (h.startsWith('[') && h.endsWith(']')) {
    h = h.slice(1, -1)
  }
  while (h.endsWith('.')) h = h.slice(0, -1)
  return h
}

function isHostAllowed(host: string, allowHosts: readonly string[]): boolean {
  for (const entry of allowHosts) {
    if (typeof entry !== 'string' || entry.length === 0) continue
    const normalized = normalizeHost(entry)
    if (normalized.length === 0) continue
    if (normalized.startsWith('*.')) {
      const suffix = normalized.slice(2)
      if (suffix.length > 0 && host.endsWith(`.${suffix}`)) return true
    } else if (host === normalized) {
      return true
    }
  }
  return false
}

function ssrfBlocked(reason: string, details: Record<string, unknown>): SelfImpulseError {
  return new SelfImpulseError('SSRF_BLOCKED', `SSRF guard rejected target (${reason})`, {
    details: { reason, ...details }
  })
}
