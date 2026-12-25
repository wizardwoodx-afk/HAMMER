/**
 * SelfImpulse — the web navigation gate.
 *
 * Every navigation an agent-driven browser performs is adjudicated here
 * before the engine touches a page. The gate is the single chokepoint for
 * four attack classes:
 *
 * 1. **scheme smuggling** (`javascript:`, `file:`, `data:`, `chrome:`) and
 *    **credential-in-URL smuggling** (`https://user:pass@host/`) — an
 *    explicit scheme allowlist plus userinfo denial;
 * 2. **SSRF against the machine and its cloud metadata** (`127.0.0.1`,
 *    `169.254.169.254`, `::ffff:` mapped IPv6, DNS rebinding) — every target
 *    is resolved ONCE, the answers are pinned in a bounded TTL cache, and
 *    every answer (IPv4 and IPv6, including IPv4 embedded in IPv6) is
 *    checked with the existing SSRF guard before the navigation is allowed;
 * 3. **phishing via lookalike hosts** — punycode decode, mixed-script and
 *    confusable detection, brand-placement rules (see `hostIdentity`);
 * 4. **policy escapes** — port policy and glob allow/deny lists.
 *
 * Pinning is the rebinding defense: within one TTL window a host always
 * uses the answers that were verified together, so an attacker cannot flip
 * a name between the check and the connect by re-answering DNS. A caller
 * holding pins from an earlier verdict can require the resolution to still
 * match them (`pinnedAddresses`), and {@link UrlGate.attest} re-runs the
 * whole policy over a previously minted token before an adapter navigates.
 *
 * Invariants:
 * - Fail closed: unparseable, oversized, ambiguous or unresolvable targets
 *   are refused with a typed error, never warned through.
 * - Deterministic: time comes only from the injected {@link Clock}, network
 *   answers only from the injected resolver (tests script it).
 * - Bounded: URL cap, host/label caps, answer cap, pin-cache capacity, and
 *   pattern caps.
 */

import { lookup as dnsLookup } from 'node:dns/promises'
import { SelfImpulseError } from '@shared/contracts'
import { isValidAddress, parseAddress } from '../../ciphercore/netaddr'
import { systemClock, type Clock } from '../clock'
import { assertPublicUrl } from '../ssrf'
import {
  canonicalizeHost,
  confusableAsciiOf,
  hostChainViolation,
  isMixedScriptLabel,
  levenshtein,
  MAX_HOST_LENGTH,
  normalizeHostForPin,
  PROTECTED_LOGIN_BRANDS,
  skeletonOf
} from './hostIdentity'

// ---------------------------------------------------------------------------
// Bounds and defaults
// ---------------------------------------------------------------------------

/** Maximum URL length the gate will even parse. */
export const MAX_GATED_URL_LENGTH = 4096

/** Default pin-cache capacity: 256 hosts. */
export const DEFAULT_PIN_CACHE_CAPACITY = 256

/** Default pin TTL: 60 seconds. */
export const DEFAULT_PIN_TTL_MS = 60_000

/** Hard ceiling for a configured pin TTL (10 minutes). */
export const MAX_PIN_TTL_MS = 600_000

/** Maximum DNS answers verified for one host before refusing. */
export const MAX_DNS_ANSWERS = 64

/** Maximum characters in one glob pattern. */
export const MAX_PATTERN_LENGTH = 512

// ---------------------------------------------------------------------------
// DNS resolution seam
// ---------------------------------------------------------------------------

/**
 * Hostname -> resolved IP answers (A/AAAA, as strings). Implementations
 * throw on failure; the gate converts any throw into a typed, fail-closed
 * refusal. An empty answer is also a refusal - "no addresses" is not
 * "no risk".
 */
export interface DnsResolverPort {
  lookup(host: string): Promise<readonly string[]>
}

/** The production resolver: Node's `dns.lookup({ all: true })`. */
export class NodeDnsResolver implements DnsResolverPort {
  async lookup(host: string): Promise<readonly string[]> {
    const answers = await dnsLookup(host, { all: true, verbatim: true })
    return answers.map((a) => a.address)
  }
}

// ---------------------------------------------------------------------------
// Verdicts
// ---------------------------------------------------------------------------

/** Closed reason catalog carried in every refusal's details. */
export type UrlGateReason =
  | 'unparseable'
  | 'host-missing'
  | 'scheme-denied'
  | 'userinfo-denied'
  | 'port-denied'
  | 'idn-invalid'
  | 'mixed-script'
  | 'confusable'
  | 'brand-impersonation'
  | 'ip-denied'
  | 'blocked-pattern'
  | 'pattern-not-allowed'
  | 'dns-failed'
  | 'dns-empty'
  | 'dns-unparseable'
  | 'dns-overflow'
  | 'private-target'
  | 'pin-mismatch'
  | 'gate-bypass'

/** Per-navigation policy. Every field is optional; defaults are fail-closed. */
export interface UrlGatePolicy {
  /** Schemes allowed (lowercase, without the colon). Default `http`/`https`. */
  readonly allowedSchemes?: readonly string[]
  /** Ports allowed. Default `[80, 443]`; the port is the effective one. */
  readonly allowedPorts?: readonly number[]
  /** fnmatch-style patterns over the normalized URL that deny on match. */
  readonly blockedUrlPatterns?: readonly string[]
  /** When non-empty, the normalized URL must match at least one pattern. */
  readonly allowedUrlPatterns?: readonly string[]
  /** Require the resolved answers to equal exactly these addresses. */
  readonly pinnedAddresses?: readonly string[]
  /** Override the protected login brand set for the placement rules. */
  readonly protectedBrands?: readonly string[]
}

/** Constructor dependencies of {@link UrlGate}. */
export interface UrlGateOptions {
  /** Time source for the pin cache and verdict stamps. Default: system clock. */
  readonly clock?: Clock
  /** DNS resolver. Default: {@link NodeDnsResolver}. Tests inject a scripted one. */
  readonly resolver?: DnsResolverPort
  /** Pin-cache capacity (1..4096). Default 256. */
  readonly pinCacheCapacity?: number
  /** Pin TTL in milliseconds (1..600000). Default 60000. */
  readonly pinTtlMs?: number
}

/**
 * The gate's success value. Adapters receive one of these and must attest
 * it immediately before navigating; a navigation without a current token is
 * a gate-bypass attempt.
 */
export interface GatedUrl {
  readonly kind: 'selfimpulse.gated-url'
  /** Normalized URL exactly as the engine will load it. */
  readonly url: string
  /** Canonical host (ASCII/punycode) the pin and brand checks were made on. */
  readonly host: string
  /** The DNS answers verified together at check time (empty for literals except the literal itself). */
  readonly pinnedAddresses: readonly string[]
  /** Clock time the verdict was minted. */
  readonly at: number
}

/** Runtime guard: only the gate mints tokens; adapters re-attest their contents. */
export function isGatedUrl(x: unknown): x is GatedUrl {
  if (x === null || typeof x !== 'object') return false
  const o = x as Record<string, unknown>
  return (
    o['kind'] === 'selfimpulse.gated-url' &&
    typeof o['url'] === 'string' &&
    o['url'].length > 0 &&
    typeof o['host'] === 'string' &&
    o['host'].length > 0 &&
    Array.isArray(o['pinnedAddresses']) &&
    o['pinnedAddresses'].every((a) => typeof a === 'string') &&
    typeof o['at'] === 'number' &&
    Number.isFinite(o['at'])
  )
}

/** Non-throwing adjudication result. */
export type UrlGateVerdict =
  | { readonly allowed: true; readonly gated: GatedUrl }
  | { readonly allowed: false; readonly error: SelfImpulseError }

// ---------------------------------------------------------------------------
// Bounded TTL pin cache (LRU on capacity, injected clock for expiry)
// ---------------------------------------------------------------------------

interface PinEntry {
  readonly addresses: readonly string[]
  readonly expiresAt: number
}

/** Small capacity-bounded TTL map; insertion order is the LRU order. */
class PinCache {
  readonly #capacity: number
  readonly #ttlMs: number
  readonly #clock: Clock
  readonly #entries = new Map<string, PinEntry>()

  constructor(capacity: number, ttlMs: number, clock: Clock) {
    this.#capacity = capacity
    this.#ttlMs = ttlMs
    this.#clock = clock
  }

  get(host: string): readonly string[] | undefined {
    const entry = this.#entries.get(host)
    if (entry === undefined) return undefined
    if (entry.expiresAt <= this.#clock.now()) {
      this.#entries.delete(host)
      return undefined
    }
    // Promote to most-recently-used.
    this.#entries.delete(host)
    this.#entries.set(host, entry)
    return entry.addresses
  }

  set(host: string, addresses: readonly string[]): void {
    if (this.#entries.has(host)) this.#entries.delete(host)
    while (this.#entries.size >= this.#capacity) {
      const oldest = this.#entries.keys().next().value
      if (oldest === undefined) break
      this.#entries.delete(oldest)
    }
    this.#entries.set(host, { addresses, expiresAt: this.#clock.now() + this.#ttlMs })
  }

  get size(): number {
    return this.#entries.size
  }
}

// ---------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------

/**
 * The fail-closed navigation policy engine. One instance per process is the
 * intended shape: the pin cache is shared so hot hosts cost one lookup per
 * TTL window, and every per-navigation knob arrives through the policy.
 */
export class UrlGate {
  readonly #clock: Clock
  readonly #resolver: DnsResolverPort
  readonly #pins: PinCache

  constructor(options: UrlGateOptions = {}) {
    this.#clock = options.clock ?? systemClock
    this.#resolver = options.resolver ?? new NodeDnsResolver()
    const capacity = options.pinCacheCapacity ?? DEFAULT_PIN_CACHE_CAPACITY
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 4096) {
      throw new SelfImpulseError('INVALID_INPUT', `UrlGate: pinCacheCapacity must be an integer in 1..4096 (got ${String(capacity)})`)
    }
    const ttl = options.pinTtlMs ?? DEFAULT_PIN_TTL_MS
    if (!Number.isInteger(ttl) || ttl < 1 || ttl > MAX_PIN_TTL_MS) {
      throw new SelfImpulseError('INVALID_INPUT', `UrlGate: pinTtlMs must be an integer in 1..${MAX_PIN_TTL_MS} (got ${String(ttl)})`)
    }
    this.#pins = new PinCache(capacity, ttl, this.#clock)
  }

  /** Current number of live pin-cache entries (diagnostics/tests). */
  pinCacheSize(): number {
    return this.#pins.size
  }

  /**
   * Adjudicate a navigation URL. Throws the typed refusal on denial, returns
   * the minted token on success.
   */
  async check(rawUrl: string, policy: UrlGatePolicy = {}): Promise<GatedUrl> {
    const verdict = await this.inspect(rawUrl, policy)
    if (!verdict.allowed) throw verdict.error
    return verdict.gated
  }

  /**
   * Non-throwing form of {@link check}: link listings and previews need a
   * verdict per candidate without a try/catch each.
   */
  async inspect(rawUrl: string, policy: UrlGatePolicy = {}): Promise<UrlGateVerdict> {
    try {
      const gated = await this.#adjudicate(rawUrl, policy)
      return { allowed: true, gated }
    } catch (error) {
      if (error instanceof SelfImpulseError) return { allowed: false, error }
      throw error
    }
  }

  /**
   * Adapter-side defense in depth: verify a candidate token is valid RIGHT
   * NOW by re-running the whole policy (including the DNS pin) against its
   * URL and requiring the same pins and host. A navigation without a
   * passing attest is a gate bypass, typed as such.
   */
  async attest(candidate: unknown, policy: UrlGatePolicy = {}): Promise<GatedUrl> {
    if (!isGatedUrl(candidate)) {
      throw gateDenied('gate-bypass', { shape: typeof candidate })
    }
    let revalidated: GatedUrl
    try {
      revalidated = await this.check(candidate.url, { ...policy, pinnedAddresses: candidate.pinnedAddresses })
    } catch (error) {
      const underlying = error instanceof SelfImpulseError ? (error.details?.['reason'] ?? error.code) : 'unknown'
      throw gateDenied('gate-bypass', { underlying })
    }
    if (normalizeHostForPin(revalidated.host) !== normalizeHostForPin(candidate.host)) {
      throw gateDenied('gate-bypass', { underlying: 'host-token-mismatch' })
    }
    return revalidated
  }

  // -- internals ------------------------------------------------------------

  async #adjudicate(rawUrl: string, policy: UrlGatePolicy): Promise<GatedUrl> {
    // 1. Parse: bounded, absolute, host-bearing.
    if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > MAX_GATED_URL_LENGTH) {
      throw gateDenied('unparseable', { length: typeof rawUrl === 'string' ? rawUrl.length : -1 })
    }
    let parsed: URL
    try {
      parsed = new URL(rawUrl)
    } catch {
      throw gateDenied('unparseable')
    }

    // 2. Scheme allowlist (default http/https only).
    const scheme = parsed.protocol.slice(0, -1).toLowerCase()
    const allowedSchemes = normalizeSchemePolicy(policy.allowedSchemes)
    if (!allowedSchemes.includes(scheme)) {
      throw gateDenied('scheme-denied', { scheme })
    }

    // 3. No credentials in the authority, ever.
    if (parsed.username !== '' || parsed.password !== '') {
      throw gateDenied('userinfo-denied', { host: parsed.hostname })
    }

    // 4. Host presence + canonical form.
    let host = parsed.hostname.toLowerCase()
    if (host === '') throw gateDenied('host-missing')
    const bracketedIpv6 = host.startsWith('[') && host.endsWith(']')
    if (bracketedIpv6) host = host.slice(1, -1)
    while (!bracketedIpv6 && host.endsWith('.')) host = host.slice(0, -1)
    if (host.length === 0 || host.length > MAX_HOST_LENGTH) throw gateDenied('host-missing', { length: host.length })

    // 5. Port policy: the effective port, default port included.
    const port = effectivePort(parsed, scheme)
    const allowedPorts = normalizePortPolicy(policy.allowedPorts)
    // Port 0 means "scheme with no default port and none given" - only an
    // explicitly allowed non-web scheme can reach it.
    if (port !== 0 && !allowedPorts.includes(port)) {
      throw gateDenied('port-denied', { port, scheme })
    }

    // 6. Host identity: literal address or name analysis.
    let canonicalHost: string
    let pinnedAddresses: readonly string[]
    if (isValidAddress(host)) {
      await assertAddressPublic(host)
      canonicalHost = canonicalAddress(host) ?? host
      pinnedAddresses = [canonicalHost]
    } else {
      const canonical = canonicalizeHost(host)
      if (canonical === undefined) throw gateDenied('idn-invalid', { host })
      const brands =
        policy.protectedBrands !== undefined
          ? new Set(policy.protectedBrands.map((b) => b.toLowerCase()))
          : PROTECTED_LOGIN_BRANDS
      for (const label of canonical.labels) {
        if (isMixedScriptLabel(label)) {
          throw gateDenied('mixed-script', { label })
        }
        const confusable = confusableAsciiOf(label)
        if (confusable !== undefined) {
          throw gateDenied('confusable', { label, ascii: confusable })
        }
        // A punycoded label one edit away from a login brand is a lookalike.
        if (canonical.sawIdn) {
          const skeleton = skeletonOf(label)
          for (const brand of brands) {
            const distance = levenshtein(skeleton, brand, 64)
            if (distance !== undefined && distance <= 1) {
              throw gateDenied('confusable', { label, brand })
            }
          }
        }
      }
      const chainReason = hostChainViolation(canonical.labels, brands)
      if (chainReason !== undefined) {
        throw gateDenied('brand-impersonation', { host: canonical.ascii, rule: chainReason })
      }
      canonicalHost = canonical.ascii

      // 7. Pattern bounds over the normalized URL (cheap, before DNS).
      this.#enforcePatterns(parsed.href, policy)

      // 8. DNS pinning: resolve once, verify every answer, cache the set.
      const answers = await this.#resolvePinned(canonicalHost)
      if (policy.pinnedAddresses !== undefined) {
        requirePinnedMatch(answers, policy.pinnedAddresses)
      }
      pinnedAddresses = answers
    }

    // Literal hosts still obey the pattern bounds.
    if (isValidAddress(host)) this.#enforcePatterns(parsed.href, policy)

    return {
      kind: 'selfimpulse.gated-url',
      url: parsed.href,
      host: canonicalHost,
      pinnedAddresses,
      at: this.#clock.now()
    }
  }

  #enforcePatterns(href: string, policy: UrlGatePolicy): void {
    for (const pattern of policy.blockedUrlPatterns ?? []) {
      if (typeof pattern !== 'string' || pattern.length === 0 || pattern.length > MAX_PATTERN_LENGTH) {
        // A deny list we cannot evaluate denies (fail closed).
        throw gateDenied('blocked-pattern', { pattern: typeof pattern === 'string' ? pattern.slice(0, 64) : typeof pattern })
      }
      if (globMatch(pattern, href)) {
        throw gateDenied('blocked-pattern', { pattern })
      }
    }
    const allowed = (policy.allowedUrlPatterns ?? []).filter((p): p is string => typeof p === 'string' && p.length > 0)
    if (allowed.length > 0 && !allowed.some((pattern) => pattern.length <= MAX_PATTERN_LENGTH && globMatch(pattern, href))) {
      throw gateDenied('pattern-not-allowed', { patterns: allowed.length })
    }
  }

  /**
   * Resolve a host once per TTL window and verify every answer. Within the
   * window the cached answers are the pin - a rebinding answer cannot take
   * effect until the verified set expires.
   */
  async #resolvePinned(host: string): Promise<readonly string[]> {
    const cached = this.#pins.get(host)
    if (cached !== undefined) return cached

    let answers: readonly string[]
    try {
      answers = await this.#resolver.lookup(host)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw addressDenied('dns-failed', { host, detail })
    }
    if (!Array.isArray(answers) || answers.length === 0) {
      throw addressDenied('dns-empty', { host })
    }
    if (answers.length > MAX_DNS_ANSWERS) {
      throw addressDenied('dns-overflow', { host, count: answers.length })
    }

    const canonical: string[] = []
    for (const answer of answers) {
      if (typeof answer !== 'string' || answer.length === 0 || answer.length > 64) {
        throw addressDenied('dns-unparseable', { host })
      }
      const bare = stripZone(answer)
      if (!isValidAddress(bare)) {
        throw addressDenied('dns-unparseable', { host })
      }
      await assertAddressPublic(bare, host)
      canonical.push(canonicalAddress(bare)!)
    }
    const pinned = Object.freeze([...canonical])
    this.#pins.set(host, pinned)
    return pinned
  }
}

// ---------------------------------------------------------------------------
// Address policy
// ---------------------------------------------------------------------------

/**
 * Verify one address is public by running it through the existing SSRF guard
 * as an IP-literal URL (the guard owns the IPv4/IPv6/reserved range tables,
 * including IPv4 embedded in IPv6). Never re-resolves: a literal has no DNS step.
 */
async function assertAddressPublic(address: string, host = address): Promise<void> {
  const bare = stripZone(address)
  if (!isValidAddress(bare)) {
    throw addressDenied('dns-unparseable', { host, address })
  }
  const literalUrl = bare.includes(':') ? `http://[${bare}]/` : `http://${bare}/`
  try {
    await assertPublicUrl(literalUrl)
  } catch (error) {
    if (error instanceof SelfImpulseError && error.code === 'SSRF_BLOCKED') {
      throw addressDenied('private-target', {
        host,
        address,
        range: error.details?.['reason'] ?? 'blocked-range'
      })
    }
    throw addressDenied('dns-unparseable', { host, address })
  }
}

/** Drop an IPv6 zone id (`fe80::1%eth0` -> `fe80::1`). */
function stripZone(address: string): string {
  const pct = address.indexOf('%')
  return pct === -1 ? address : address.slice(0, pct)
}

/** Canonical textual form of an address, or undefined when unparseable. */
function canonicalAddress(address: string): string | undefined {
  const bare = stripZone(address)
  if (!isValidAddress(bare)) return undefined
  return parseAddress(bare).text
}

/** Refuse when the pinned set differs from the freshly resolved set. */
function requirePinnedMatch(resolved: readonly string[], expected: readonly string[]): void {
  if (!Array.isArray(expected) || expected.length === 0 || expected.length > MAX_DNS_ANSWERS) {
    throw gateDenied('pin-mismatch', { expected: Array.isArray(expected) ? expected.length : -1 })
  }
  const wanted: string[] = []
  for (const entry of expected) {
    const canonical = typeof entry === 'string' ? canonicalAddress(entry) : undefined
    if (canonical === undefined) throw gateDenied('pin-mismatch', { badPin: true })
    wanted.push(canonical)
  }
  const a = [...resolved].sort()
  const b = [...wanted].sort()
  if (a.length !== b.length || a.some((value, i) => value !== b[i])) {
    throw gateDenied('pin-mismatch', { resolved: a.length, expected: b.length })
  }
}

// ---------------------------------------------------------------------------
// Scheme / port policy
// ---------------------------------------------------------------------------

const DEFAULT_SCHEMES: readonly string[] = ['http', 'https']
const DEFAULT_PORTS: readonly number[] = [80, 443]

function normalizeSchemePolicy(schemes: readonly string[] | undefined): readonly string[] {
  if (schemes === undefined) return DEFAULT_SCHEMES
  const out: string[] = []
  for (const s of schemes) {
    if (typeof s !== 'string') continue
    const norm = s.toLowerCase().replace(/:+$/, '')
    if (/^[a-z][a-z0-9+.-]{0,31}$/.test(norm) && !out.includes(norm)) out.push(norm)
  }
  return out // an empty result denies every scheme (fail closed)
}

function normalizePortPolicy(ports: readonly number[] | undefined): readonly number[] {
  if (ports === undefined) return DEFAULT_PORTS
  const out: number[] = []
  for (const p of ports) {
    if (Number.isInteger(p) && p >= 1 && p <= 65535 && !out.includes(p)) out.push(p)
  }
  return out
}

function effectivePort(parsed: URL, scheme: string): number {
  if (parsed.port !== '') {
    const port = Number(parsed.port)
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw gateDenied('port-denied', { port: parsed.port })
    }
    return port
  }
  if (scheme === 'http') return 80
  if (scheme === 'https') return 443
  return 0 // non-web scheme: no default port, so the allowlist decides
}

// ---------------------------------------------------------------------------
// fnmatch-style glob (subset: *, ?, [...] with ranges and ! negation)
// ---------------------------------------------------------------------------

/**
 * Match `text` against an fnmatch-style pattern. Supported: `*` (any run,
 * including empty), `?` (exactly one char), `[abc]`/`[a-z]`/`[!a-z]` char
 * classes (a leading `]` is literal; an unclosed `[` is a literal `[`). No
 * escape characters. Case-sensitive by contract: callers match against the
 * normalized URL.
 */
export function globMatch(pattern: string, text: string): boolean {
  if (typeof pattern !== 'string' || typeof text !== 'string') return false
  if (pattern.length > MAX_PATTERN_LENGTH) return false
  let p = 0
  let t = 0
  let star = -1
  let starText = 0
  while (t < text.length) {
    const pc = pattern[p]
    if (pc === undefined) {
      if (star === -1) return false
      p = star + 1
      starText++
      t = starText
      continue
    }
    if (pc === '*') {
      star = p
      starText = t
      p++
      continue
    }
    if (pc === '?') {
      p++
      t++
      continue
    }
    if (pc === '[') {
      const cls = matchCharClass(pattern, p, text[t]!)
      if (cls === undefined) {
        // unclosed class: '[' behaves as a literal character
        if (text[t] === '[') {
          p++
          t++
          continue
        }
        if (star === -1) return false
        p = star + 1
        starText++
        t = starText
        continue
      }
      p = cls.next
      if (!cls.matched) {
        if (star === -1) return false
        p = star + 1
        starText++
        t = starText
        continue
      }
      t++
      continue
    }
    if (pc === text[t]) {
      p++
      t++
      continue
    }
    if (star === -1) return false
    p = star + 1
    starText++
    t = starText
  }
  while (p < pattern.length && pattern[p] === '*') p++
  return p === pattern.length
}

/** Parse the class starting at pattern[start] === '['; returns end index + verdict. */
function matchCharClass(
  pattern: string,
  start: number,
  ch: string
): { readonly next: number; readonly matched: boolean } | undefined {
  let i = start + 1
  let negate = false
  if (pattern[i] === '!' || pattern[i] === '^') {
    negate = true
    i++
  }
  let matched = false
  let first = true
  while (i < pattern.length) {
    const c = pattern[i]!
    if (c === ']' && !first) {
      return { next: i + 1, matched: negate ? !matched : matched }
    }
    first = false
    if (pattern[i + 1] === '-' && pattern[i + 2] !== undefined && pattern[i + 2] !== ']') {
      const lo = c.codePointAt(0)!
      const hi = pattern[i + 2]!.codePointAt(0)!
      const cp = ch.codePointAt(0)!
      if (cp >= lo && cp <= hi) matched = true
      i += 3
      continue
    }
    if (c === ch) matched = true
    i++
  }
  return undefined // unclosed class
}

// ---------------------------------------------------------------------------
// Typed refusals
// ---------------------------------------------------------------------------

/** A policy refusal (scheme, host identity, patterns, pins, bypass). */
function gateDenied(reason: UrlGateReason, details: Record<string, unknown> = {}): SelfImpulseError {
  return new SelfImpulseError('CONFINEMENT_DENIED', `web safety gate refused target (${reason})`, {
    details: { reason, ...details }
  })
}

/** An address/reachability refusal (private target, DNS failure). */
function addressDenied(reason: UrlGateReason, details: Record<string, unknown> = {}): SelfImpulseError {
  return new SelfImpulseError('SSRF_BLOCKED', `web safety gate refused target (${reason})`, {
    details: { reason, ...details }
  })
}
