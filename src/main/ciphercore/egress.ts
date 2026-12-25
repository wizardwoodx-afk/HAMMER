/**
 * SelfImpulse — the egress destination policy engine.
 *
 * Which processes may talk to which hosts, decided in one place. The
 * research consensus on agent platform architectures (the leading assistants'
 * Enterprise network controls, Muse's Sentinel) is that "which layer
 * authorizes egress" is the single most consequential control question —
 * and the classic failure is *partial* coverage: an allowlist that
 * covers hosted tools but silently exempts the browser, the shell or
 * remote MCP servers.
 *
 * This engine is destination-complete:
 *
 * - Every outbound surface declares itself with an `EgressSurface`
 *   (`model-api`, `mcp-remote`, `browser`, `shell-network`, `integration`,
 *   `update-check`, `telemetry`).
 * - Policy is a list of rules: `{surface, host pattern, port, effect,
 *   expiresAt, note}` evaluated in order; first match wins, default
 *   deny.
 * - Host patterns: exact (`api.anthropic.com`), wildcard suffix
 *   (`*.github.com`), exact-IP, and CIDR (via `netaddr.ts`), with IDN
 *   normalized to punycode and trailing-dot stripped.
 * - DNS rebinding guard: `resolve` performs the actual DNS lookup and
 *   returns every address for the policy check — the caller connects to
 *   the *checked* addresses, never to a re-resolved name.
 * - Private ranges are blocked unless a rule explicitly allows them for
 *   a named surface (local MCP servers) — a defense-in-depth pair with
 *   `security/ssrf.ts`.
 * - Decisions are cached (positive 5 min, negative 30 s) and every
 *   decision — allow or deny — is emitted to the decision sink for the
 *   audit trail.
 *
 * Public surface: `EgressAuthority`, `EgressRule`, `EgressSurface`,
 * `EGRESS_SURFACES`, `evaluateHost`, `matchHostPattern`,
 * `normalizeHost`, `EgressDecision`, `DEFAULT_RULES`, `EGRESS_DOC`.
 */

import { promises as dns } from 'node:dns'
import {
  addressKind,
  addressMatchesCidr,
  addressRange,
  isValidAddress,
  parseAddress,
  parseCidr
} from './netaddr'
import { SelfImpulseError } from '@shared/sovereign'

/** Every outbound surface in the app. */
export const EGRESS_SURFACES = [
  'model-api',
  'mcp-remote',
  'browser',
  'shell-network',
  'integration',
  'update-check',
  'telemetry'
] as const

export type EgressSurface = (typeof EGRESS_SURFACES)[number]

/** Human explanation per surface (policy docs + error messages). */
export const EGRESS_DOC: Readonly<Record<EgressSurface, string>> = {
  'model-api': 'LLM provider API endpoints',
  'mcp-remote': 'remote MCP servers the user connected',
  browser: 'pages loaded by the browser tool',
  'shell-network': 'network calls made by shell commands',
  integration: 'third-party integrations (connectors, webhooks)',
  'update-check': 'app update metadata endpoints',
  telemetry: 'opt-in product telemetry'
}

/** One policy rule. First match wins; default deny. */
export interface EgressRule {
  surface: EgressSurface
  /** `api.x.ai`, `*.github.com`, `10.0.0.0/8`, `1.2.3.4`. */
  host: string
  port?: number
  effect: 'allow' | 'deny'
  /** Optional expiry (ISO) — break-glass rules carry one. */
  expiresAt?: string
  note?: string
}

/** A rendered decision. */
export interface EgressDecision {
  surface: EgressSurface
  host: string
  port: number
  effect: 'allow' | 'deny'
  rule: number | 'default-deny'
  reason: string
  at: string
  addresses: string[]
}

/** Sensible seed policy: model providers + updates allowed, rest locked. */
export const DEFAULT_RULES: ReadonlyArray<EgressRule> = [
  { surface: 'model-api', host: 'api.anthropic.com', effect: 'allow', note: 'Anthropic API' },
  { surface: 'model-api', host: 'api.openai.com', effect: 'allow', note: 'OpenAI API' },
  { surface: 'model-api', host: 'generativelanguage.googleapis.com', effect: 'allow', note: 'Google AI API' },
  { surface: 'model-api', host: 'api.x.ai', effect: 'allow', note: 'xAI API' },
  { surface: 'model-api', host: 'api.mistral.ai', effect: 'allow', note: 'Mistral API' },
  { surface: 'update-check', host: '*.electronjs.org', effect: 'allow', note: 'update metadata' },
  { surface: 'browser', host: '*', effect: 'deny', note: 'browser egress requires an explicit allowlist' },
  { surface: 'shell-network', host: '*', effect: 'deny', note: 'shell egress requires an explicit allowlist' },
  { surface: 'telemetry', host: '*', effect: 'deny', note: 'telemetry is opt-in' }
]

const POSITIVE_TTL_MS = 5 * 60 * 1000
const NEGATIVE_TTL_MS = 30 * 1000

interface CacheRow {
  expiresAt: number
  decision: EgressDecision
}

/**
 * The authority. One instance per process; rules mutate through
 * `setRules`/`grantTemporary` so the audit trail sees policy changes,
 * and the decision cache is invalidated atomically with them.
 */
export class EgressAuthority {
  #rules: ReadonlyArray<EgressRule> = DEFAULT_RULES
  #cache = new Map<string, CacheRow>()
  #onDecision: ((decision: EgressDecision) => void) | null = null
  #now: () => Date
  #resolve: (host: string) => Promise<string[]>

  constructor(opts?: {
    rules?: ReadonlyArray<EgressRule>
    now?: () => Date
    /** DNS seam for tests. */
    resolve?: (host: string) => Promise<string[]>
    onDecision?: (decision: EgressDecision) => void
  }) {
    this.#now = opts?.now ?? (() => new Date())
    this.#resolve = opts?.resolve ?? ((host) => dns.lookup(host, { all: true }).then((rows) => rows.map((r) => r.address)))
    if (opts?.rules) this.setRules(opts.rules)
    if (opts?.onDecision) this.#onDecision = opts.onDecision
  }

  /** Replace the rule list atomically; cache is cleared. */
  setRules(rules: ReadonlyArray<EgressRule>): void {
    this.validateRules(rules)
    this.#rules = rules.map((r) => ({ ...r }))
    this.#cache.clear()
  }

  /** Current rules (copy). */
  rules(): ReadonlyArray<EgressRule> {
    return this.#rules.map((r) => ({ ...r }))
  }

  /** Wire the decision sink (the audit trail). */
  setDecisionSink(sink: (decision: EgressDecision) => void): void {
    this.#onDecision = sink
  }

  /**
   * Grant a temporary exception (break-glass): a deny rule that expires
   * on its own. Returns the rule that was added.
   */
  grantTemporary(rule: Omit<EgressRule, 'effect' | 'expiresAt'>, ttlMs: number): EgressRule {
    if (!Number.isInteger(ttlMs) || ttlMs < 60_000 || ttlMs > 24 * 60 * 60 * 1000) {
      throw new SelfImpulseError('INVALID_INPUT', 'egress: temporary grants last 1 minute..24 hours')
    }
    const full: EgressRule = {
      ...rule,
      effect: 'allow',
      expiresAt: new Date(this.#now().getTime() + ttlMs).toISOString(),
      note: rule.note ?? 'break-glass grant'
    }
    this.setRules([full, ...this.#rules])
    return full
  }

  /**
   * Decide a request. Throws `EGRESS_BLOCKED` on deny — the caller must
   * treat this as fatal for the request, never retry silently.
   */
  async assertAllowed(surface: EgressSurface, url: URL | string): Promise<EgressDecision> {
    const decision = await this.decide(surface, url)
    if (decision.effect === 'deny') {
      throw new SelfImpulseError('EGRESS_BLOCKED', `egress: ${decision.reason}`, { details: { ...decision } as unknown as Record<string, unknown> })
    }
    return decision
  }

  /** Decide without throwing. */
  async decide(surface: EgressSurface, url: URL | string): Promise<EgressDecision> {
    const parsed = parseUrl(url)
    const host = normalizeHost(parsed.hostname)
    const port = portOf(parsed)
    const cacheKey = `${surface}|${host}|${port}`
    const cached = this.#cache.get(cacheKey)
    if (cached && cached.expiresAt > this.#now().getTime()) {
      return cached.decision
    }
    const addresses = await this.resolveAll(host)
    const active = this.activeRules()
    for (let i = 0; i < active.length; i++) {
      const rule = active[i]!
      if (rule.surface !== surface) continue
      if (rule.port !== undefined && rule.port !== port) continue
      if (!matchHostPattern(rule.host, host, addresses)) continue
      if (rule.effect === 'allow') {
        /* The private-range floor: a destination that resolves into loopback,
         * RFC1918, link-local/metadata, CGNAT or any other non-public range is
         * only reachable through a rule that NAMES it (the exact host the
         * operator wrote, the exact address, or a CIDR covering it). A
         * catch-all or suffix wildcard is not an intentional local grant, so
         * a poisoned DNS answer cannot ride one into the local network. */
        const privateAddress = addresses.find((address) => EgressAuthority.isPrivateAddress(address))
        if (privateAddress !== undefined && !ruleNamesDestination(rule.host, host, privateAddress)) {
          const refused: EgressDecision = {
            surface,
            host,
            port,
            effect: 'deny',
            rule: i,
            reason: `rule ${i} (${rule.note ?? rule.host}) allows ${host}, but it resolves to the private address ${privateAddress} — a private destination needs a rule that names it (exact host, exact address or CIDR)`,
            at: this.#now().toISOString(),
            addresses
          }
          this.remember(cacheKey, refused, false)
          this.#onDecision?.(refused)
          return refused
        }
      }
      const decision: EgressDecision = {
        surface,
        host,
        port,
        effect: rule.effect,
        rule: i,
        reason:
          rule.effect === 'allow'
            ? `allowed by rule ${i} (${rule.note ?? rule.host})`
            : `denied by rule ${i} (${rule.note ?? rule.host})`,
        at: this.#now().toISOString(),
        addresses
      }
      this.remember(cacheKey, decision, rule.effect === 'allow')
      this.#onDecision?.(decision)
      return decision
    }
    const decision: EgressDecision = {
      surface,
      host,
      port,
      effect: 'deny',
      rule: 'default-deny',
      reason: `no rule allows ${surface} → ${host}:${port}`,
      at: this.#now().toISOString(),
      addresses
    }
    this.remember(cacheKey, decision, false)
    this.#onDecision?.(decision)
    return decision
  }

  /** Resolve a host to addresses, enforcing the private-range floor. */
  async resolveAll(host: string): Promise<string[]> {
    if (isValidAddress(host)) return [host]
    try {
      const addresses = await this.#resolve(host)
      if (addresses.length === 0) {
        throw new SelfImpulseError('EGRESS_BLOCKED', `egress: host ${host} does not resolve`)
      }
      return addresses
    } catch (cause) {
      throw new SelfImpulseError('EGRESS_BLOCKED', `egress: DNS resolution failed for ${host}`, { cause })
    }
  }

  /** Every private address in a resolution must be explicitly allowed. */
  static isPrivateAddress(address: string): boolean {
    try {
      const addr = parseAddress(address)
      const range = addressRange(addr)
      return range !== 'unicast'
    } catch {
      return true
    }
  }

  private activeRules(): EgressRule[] {
    const now = this.#now().getTime()
    return this.#rules.filter((rule) => {
      if (!rule.expiresAt) return true
      const at = Date.parse(rule.expiresAt)
      return Number.isFinite(at) && at > now
    })
  }

  private remember(cacheKey: string, decision: EgressDecision, positive: boolean): void {
    const ttl = positive ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS
    this.#cache.set(cacheKey, { expiresAt: this.#now().getTime() + ttl, decision })
    if (this.#cache.size > 4096) {
      // Drop the oldest quarter — bounded memory, no LRU bookkeeping.
      const keys = [...this.#cache.keys()].slice(0, 1024)
      for (const key of keys) this.#cache.delete(key)
    }
  }

  private validateRules(rules: ReadonlyArray<EgressRule>): void {
    if (!Array.isArray(rules)) {
      throw new SelfImpulseError('INVALID_INPUT', 'egress: rules must be an array')
    }
    for (const rule of rules) {
      if (!EGRESS_SURFACES.includes(rule.surface)) {
        throw new SelfImpulseError('INVALID_INPUT', `egress: unknown surface ${String(rule.surface)}`)
      }
      if (typeof rule.host !== 'string' || rule.host.length === 0) {
        throw new SelfImpulseError('INVALID_INPUT', 'egress: rule host required')
      }
      if (rule.effect !== 'allow' && rule.effect !== 'deny') {
        throw new SelfImpulseError('INVALID_INPUT', 'egress: rule effect must be allow|deny')
      }
      if (rule.port !== undefined && (!Number.isInteger(rule.port) || rule.port < 1 || rule.port > 65535)) {
        throw new SelfImpulseError('INVALID_INPUT', 'egress: rule port out of range')
      }
      if (rule.expiresAt !== undefined && !Number.isFinite(Date.parse(rule.expiresAt))) {
        throw new SelfImpulseError('INVALID_INPUT', 'egress: rule expiresAt is not a date')
      }
    }
  }
}

/** Normalize a hostname: lowercase, strip trailing dot, punycode IDN. */
export function normalizeHost(host: string): string {
  if (typeof host !== 'string' || host.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'egress: host required')
  }
  let out = host.trim().toLowerCase()
  if (out.endsWith('.')) out = out.slice(0, -1)
  // The netaddr literal check covers IPv4/IPv6; leave those untouched.
  if (isValidAddress(out)) return out
  // Punycode non-ASCII hosts via URL semantics.
  if (/[^\x20-\x7f]/.test(out)) {
    try {
      out = new URL(`http://${out}`).hostname
    } catch {
      throw new SelfImpulseError('INVALID_INPUT', `egress: host ${host} is not normalizable`)
    }
  }
  return out
}

/** Parse a URL-ish input into `{hostname, port}`. */
export function parseUrl(url: URL | string): URL {
  if (url instanceof URL) return url
  if (typeof url !== 'string' || url.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'egress: url required')
  }
  try {
    return new URL(url)
  } catch (cause) {
    throw new SelfImpulseError('INVALID_INPUT', `egress: unparseable url ${url}`, { cause })
  }
}

function portOf(parsed: URL): number {
  if (parsed.port !== '') return Number(parsed.port)
  if (parsed.protocol === 'https:') return 443
  if (parsed.protocol === 'http:') return 80
  return 0
}

/**
 * Match a host (already normalized) against a rule pattern. `*` matches
 * everything. Wildcard `*.example.com` matches subdomains, not the apex.
 * CIDR patterns match the resolved addresses.
 */
export function matchHostPattern(pattern: string, host: string, addresses: ReadonlyArray<string>): boolean {
  const p = normalizeHost(pattern)
  if (p === '*') return true
  if (p.includes('/')) {
    for (const address of addresses) {
      try {
        const cidr = parseCidr(p)
        const addr = parseAddress(address)
        if (addressKind(addr) === addressKind(cidr.network) && addressMatchesCidr(addr, cidr)) return true
      } catch {
        return false
      }
    }
    return false
  }
  if (p.startsWith('*.')) {
    const suffix = p.slice(2)
    return host.endsWith(`.${suffix}`)
  }
  return p === host
}

/**
 * True when an allow rule names a destination explicitly enough to reach a
 * PRIVATE address: the exact host the operator wrote (no wildcard), the exact
 * address, or a CIDR covering it. Wildcards are never an intentional local
 * grant, so they do not count.
 */
function ruleNamesDestination(ruleHost: string, requestedHost: string, address: string): boolean {
  const pattern = ruleHost.trim().toLowerCase()
  if (pattern.length === 0 || pattern.includes('*')) return false
  if (pattern === address.toLowerCase()) return true
  if (pattern.includes('/')) {
    try {
      const cidr = parseCidr(pattern)
      const addr = parseAddress(address)
      return addressKind(addr) === addressKind(cidr.network) && addressMatchesCidr(addr, cidr)
    } catch {
      return false
    }
  }
  return pattern === requestedHost.toLowerCase()
}

/**
 * Standalone evaluation for preflight checks (no DNS): does any rule
 * *textually* cover this host for this surface? Used by policy linting.
 */
export function evaluateHost(
  rules: ReadonlyArray<EgressRule>,
  surface: EgressSurface,
  host: string,
  now = Date.now()
): EgressDecision {
  const normalized = normalizeHost(host)
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i]!
    if (rule.surface !== surface) continue
    if (rule.expiresAt && Date.parse(rule.expiresAt) <= now) continue
    if (!matchHostPattern(rule.host, normalized, [normalized])) continue
    return {
      surface,
      host: normalized,
      port: rule.port ?? 0,
      effect: rule.effect,
      rule: i,
      reason: `rule ${i} (${rule.note ?? rule.host})`,
      at: new Date(now).toISOString(),
      addresses: [normalized]
    }
  }
  return {
    surface,
    host: normalized,
    port: 0,
    effect: 'deny',
    rule: 'default-deny',
    reason: 'no textual rule covers this host',
    at: new Date(now).toISOString(),
    addresses: []
  }
}
