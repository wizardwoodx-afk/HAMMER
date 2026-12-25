/**
 * SSRF / navigation URL guard.
 *
 * Anything that can be steered at a URL - a connector payload, a fetched
 * preview, a model-proposed link - passes through here first. The guard is
 * fail-closed and deterministic: non-http(s) schemes, embedded credentials,
 * loopback / private / link-local / CGNAT addresses, the cloud metadata IP,
 * and known-internal hostnames are all refused. An optional host allowlist
 * tightens it further.
 *
 * Pure: no network, no DNS, no clock. The same input always yields the same
 * verdict, so it is safe to use from the renderer, a test, or the engine.
 */

import { CoWorkError } from '@co-think/contracts'

export type UrlVerdict = 'allowed' | 'blocked'

export interface UrlDecision {
  readonly verdict: UrlVerdict
  /** Populated when blocked: a short machine-stable reason code. */
  readonly reason: string | null
  /** The normalized URL string when allowed; the raw input when blocked. */
  readonly url: string
}

export interface UrlGuardOptions {
  /** Schemes that may be fetched. Defaults to http + https only. */
  readonly allowedProtocols?: readonly string[]
  /** Permit loopback/private/link-local hosts. Default false (blocks SSRF). */
  readonly allowPrivateHosts?: boolean
  /** When non-empty, only these exact hosts (case-insensitive) may be fetched. */
  readonly allowedHosts?: readonly string[]
  /** When non-empty, only these ports may be used. */
  readonly allowedPorts?: readonly number[]
  /** Refuse URLs that embed a username or password. Default true. */
  readonly blockCredentials?: boolean
  /** Extra hostnames to always refuse (e.g. internal service names). */
  readonly blockedHosts?: readonly string[]
}

export class UrlBlockedError extends CoWorkError {
  constructor(reason: string) {
    super({
      code: 'common/invalid-input',
      message: reason,
      userSafeMessage: 'That address is not allowed to be fetched.'
    })
    this.name = 'UrlBlockedError'
  }
}

const DEFAULT_PROTOCOLS: readonly string[] = ['http:', 'https:']

/** Hostnames that are internal by convention and must never be fetched. */
const INTERNAL_HOSTNAMES: readonly string[] = [
  'localhost',
  'metadata',
  'metadata.google.internal',
  'instance-data',
  'instance-data.ec2.internal'
]

/** Parse a dotted-quad IPv4 into four octets, or null when it is not one. */
export function parseIpv4(host: string): readonly number[] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(host)
  if (match === null) return null
  const parts = [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])]
  return parts.every((part) => part >= 0 && part <= 255) ? parts : null
}

/** Whether a dotted-quad IPv4 is in a private / loopback / link-local / reserved range. */
export function isPrivateIpv4(parts: readonly number[]): boolean {
  const [a, b] = parts
  if (a === undefined || b === undefined) return false
  if (a === 0 || a === 10 || a === 127) return true // this-host, private, loopback
  if (a === 169 && b === 254) return true // link-local (incl. 169.254.169.254 metadata)
  if (a === 172 && b >= 16 && b <= 31) return true // private
  if (a === 192 && b === 168) return true // private
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT
  if (a >= 224) return true // multicast + reserved
  return false
}

/**
 * Expand an IPv6 literal into its eight 16-bit groups, or null when it is not
 * a well-formed address. Accepts brackets, a zone suffix, `::` compression,
 * and an embedded dotted-quad tail. Parsing to groups (rather than string
 * prefixes) is what makes every textual spelling of an address classify the
 * same way.
 */
export function expandIpv6(host: string): readonly number[] | null {
  let value = host.trim().toLowerCase()
  if (value.startsWith('[') && value.endsWith(']')) value = value.slice(1, -1)
  const zone = value.indexOf('%')
  if (zone >= 0) value = value.slice(0, zone)
  if (value.length === 0) return null

  // Rewrite an embedded dotted-quad tail ("::ffff:127.0.0.1") as two hextets.
  const lastColon = value.lastIndexOf(':')
  if (lastColon >= 0 && value.slice(lastColon + 1).includes('.')) {
    const v4 = parseIpv4(value.slice(lastColon + 1))
    if (v4 === null) return null
    value = `${value.slice(0, lastColon + 1)}${((v4[0]! << 8) | v4[1]!).toString(16)}:${((v4[2]! << 8) | v4[3]!).toString(16)}`
  }

  const halves = value.split('::')
  if (halves.length > 2) return null
  const left = halves[0] === '' ? [] : halves[0]!.split(':')
  const right = halves.length === 2 && halves[1] !== '' ? halves[1]!.split(':') : []
  if (halves.length === 1 && left.length !== 8) return null
  const missing = 8 - left.length - right.length
  if (halves.length === 2 && missing < 1) return null
  const groups = [...left, ...Array<string>(Math.max(0, missing)).fill('0'), ...right]
  if (groups.length !== 8) return null
  const parsed = groups.map((group) => (/^[0-9a-f]{1,4}$/u.test(group) ? parseInt(group, 16) : Number.NaN))
  return parsed.every((group) => Number.isFinite(group)) ? parsed : null
}

/** Whether an IPv6 literal is loopback, unique-local, link-local or mapped-private. */
export function isPrivateIpv6(host: string): boolean {
  const groups = expandIpv6(host)
  if (groups === null) return false
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups as [number, number, number, number, number, number, number, number]
  if (groups.every((group) => group === 0)) return true // unspecified ::
  if (groups.slice(0, 7).every((group) => group === 0) && g7 === 1) return true // loopback ::1
  if ((g0 & 0xfe00) === 0xfc00) return true // unique-local fc00::/7
  if ((g0 & 0xffc0) === 0xfe80) return true // link-local fe80::/10
  if ((g0 & 0xffc0) === 0xfec0) return true // site-local fec0::/10 (deprecated, still internal)
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true // discard-only 100::/64

  const embedded = (): boolean => {
    const v4 = [g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff]
    return isPrivateIpv4(v4)
  }
  // IPv4-mapped ::ffff:a.b.c.d and IPv4-compatible ::a.b.c.d.
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && (g5 === 0 || g5 === 0xffff)) {
    return embedded()
  }
  // IPv4-translated ::ffff:0:a.b.c.d.
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) {
    return embedded()
  }
  // NAT64 64:ff9b::/96.
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return embedded()
  }
  // 6to4 2002::/16 embeds the IPv4 address in the next two groups.
  if (g0 === 0x2002) {
    return isPrivateIpv4([g1 >> 8, g1 & 0xff, g2 >> 8, g2 & 0xff])
  }
  return false
}

/** Normalize a hostname: lowercase, strip a trailing dot, strip brackets from IPv6. */
function normalizeHost(host: string): string {
  let value = host.trim().toLowerCase()
  if (value.startsWith('[') && value.endsWith(']')) {
    value = value.slice(1, -1)
  }
  if (value.endsWith('.')) {
    value = value.slice(0, -1)
  }
  return value
}

/** Whether a hostname is internal/private and should be refused under default rules. */
export function isBlockedHost(host: string, options: UrlGuardOptions = {}): boolean {
  const normalized = normalizeHost(host)
  if (normalized.length === 0) return true

  const extra = options.blockedHosts ?? []
  if (extra.some((entry) => normalizeHost(entry) === normalized)) return true

  if (options.allowPrivateHosts === true) return false

  if (INTERNAL_HOSTNAMES.includes(normalized)) return true
  if (normalized.endsWith('.localhost') || normalized.endsWith('.local')) return true

  if (normalized.includes(':')) {
    return isPrivateIpv6(normalized)
  }
  const parts = parseIpv4(normalized)
  if (parts !== null) {
    return isPrivateIpv4(parts)
  }
  return false
}

/**
 * Classify a URL without throwing. This is the pure core; `assertSafeFetchUrl`
 * wraps it with an exception.
 */
export function classifyUrl(input: string, options: UrlGuardOptions = {}): UrlDecision {
  const trimmed = input.trim()
  if (trimmed.length === 0) {
    return { verdict: 'blocked', reason: 'empty-url', url: trimmed }
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { verdict: 'blocked', reason: 'malformed-url', url: trimmed }
  }

  const protocols = options.allowedProtocols ?? DEFAULT_PROTOCOLS
  if (!protocols.includes(parsed.protocol)) {
    return { verdict: 'blocked', reason: `scheme:${parsed.protocol}`, url: trimmed }
  }

  if (options.blockCredentials !== false && (parsed.username !== '' || parsed.password !== '')) {
    return { verdict: 'blocked', reason: 'credentials-in-url', url: trimmed }
  }

  const host = parsed.hostname
  if (isBlockedHost(host, options)) {
    return { verdict: 'blocked', reason: 'private-or-internal-host', url: trimmed }
  }

  const allowlist = options.allowedHosts ?? []
  if (allowlist.length > 0) {
    const allowed = allowlist.some((entry) => normalizeHost(entry) === normalizeHost(host))
    if (!allowed) {
      return { verdict: 'blocked', reason: 'host-not-allowlisted', url: trimmed }
    }
  }

  const ports = options.allowedPorts ?? []
  if (ports.length > 0) {
    const port = parsed.port === '' ? (parsed.protocol === 'https:' ? 443 : 80) : Number(parsed.port)
    if (!ports.includes(port)) {
      return { verdict: 'blocked', reason: `port:${port}`, url: trimmed }
    }
  }

  return { verdict: 'allowed', reason: null, url: parsed.toString() }
}

/**
 * Throw `UrlBlockedError` unless the URL is safe to fetch. The single call a
 * connector or fetch tool should make before touching the network.
 */
export function assertSafeFetchUrl(input: string, options: UrlGuardOptions = {}): string {
  const decision = classifyUrl(input, options)
  if (decision.verdict === 'blocked') {
    throw new UrlBlockedError(decision.reason ?? 'blocked')
  }
  return decision.url
}

/** Convenience predicate for callers that want a boolean, not an exception. */
export function isSafeFetchUrl(input: string, options: UrlGuardOptions = {}): boolean {
  return classifyUrl(input, options).verdict === 'allowed'
}