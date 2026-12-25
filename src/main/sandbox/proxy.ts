/**
 * SelfImpulse — the out-of-band credential proxy.
 *
 * Sandboxed tools hold *capability without possession*: they may ask that a
 * credential be used on their behalf, but the secret itself never crosses
 * into sandbox memory, arguments or environment. The proxy:
 *
 * - issues `ProxyGrant`s — an opaque handle, the destination domains it
 *   answers for, a call quota and a TTL (defaults: 100 calls, 15 minutes) —
 *   and persists the grant ledger atomically;
 * - checks every `use` against four independent gates before fetching:
 *   existence, revocation, expiry and domain confinement (subdomain
 *   semantics shared with the capability algebra), then quota;
 * - delegates the actual fetch to the injected `CredentialSource` port —
 *   the only component that ever touches real secrets — and returns the
 *   material to the *caller side only*, so injection happens in trusted
 *   code that already holds the right to talk to the destination;
 * - records every issue, use, denial and revocation as an audit event, and
 *   keeps a bounded in-memory event ring for the console.
 *
 * Denials are typed, machine-comparable `SelfImpulseError`s:
 * `VAULT_ENTRY_NOT_FOUND` (no such grant), `CAPABILITY_EXPIRED` (revoked
 * or past TTL), `CONFINEMENT_DENIED` (destination domain not covered) and
 * `RATE_LIMITED` (quota exhausted).
 *
 * Node builtins only.
 */

import { join } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { AtomicJsonFile } from '../sovereign-support'
import {
  SelfImpulseError, zProxyGrant, type ProxyGrant } from '@shared/sovereign'
import { domainCovers, isValidDomain } from './capabilities'

export type { ProxyGrant } from '@shared/sovereign'

/** Default call quota per grant. */
export const DEFAULT_PROXY_QUOTA = 100

/** Default time-to-live for a grant. */
export const DEFAULT_PROXY_TTL_MS = 15 * 60_000

/** Largest quota a single grant may carry. */
export const MAX_PROXY_QUOTA = 10_000

/** Longest TTL a single grant may carry. */
export const MAX_PROXY_TTL_MS = 24 * 60 * 60_000

/** Largest number of audit events kept in the in-memory ring. */
export const AUDIT_RING = 500

/**
 * The port that fetches real credential material for a handle. Implemented
 * by the vault in the trusted main process — never inside a sandbox.
 */
export interface CredentialSource {
  /**
   * Fetches the material for `handle` to be presented at `destination`.
   * The returned header/value pair is handed back to the *caller* of the
   * proxy, never into sandbox arguments.
   */
  fetch(handle: string, destination: string): Promise<ProxyCredentialMaterial>
}

/** How the caller side presents the credential on its outbound request. */
export interface ProxyCredentialMaterial {
  /** Header name (e.g. `Authorization`, `X-API-Key`). */
  header: string
  /** Header value or token (the actual secret material). */
  value: string
}

/** One audit event, JSON-safe, written to the in-memory ring + sink. */
export type ProxyAuditEvent =
  | { type: 'issued'; at: string; handle: string; domains: string[]; quota: number; expiresAt: string }
  | { type: 'used'; at: string; handle: string; destination: string; remainingQuota: number }
  | { type: 'denied'; at: string; handle: string; destination: string; reason: string }
  | { type: 'revoked'; at: string; handle: string }

/** Options for the proxy constructor. */
export interface CredentialProxyOptions {
  /** Directory for the persisted grant ledger. */
  storeDir: string
  /** The injected port that fetches real credentials. */
  source: CredentialSource
  /** Default quota (default 100). */
  defaultQuota?: number
  /** Default TTL in milliseconds (default 15 minutes). */
  defaultTtlMs?: number
  /** Clock injection for deterministic tests. */
  now?: () => Date
  /** Optional sink receiving every audit event (journal wiring). */
  onEvent?: (event: ProxyAuditEvent) => void
}

/**
 * The credential proxy. One instance owns one ledger file
 * (`proxy-grants.json` in the store dir) written atomically.
 */
export class CredentialProxy {
  readonly #ledger: AtomicJsonFile<ProxyGrant[]>
  readonly #storeDir: string
  readonly #source: CredentialSource
  readonly #defaultQuota: number
  readonly #defaultTtlMs: number
  readonly #now: () => Date
  readonly #onEvent: ((event: ProxyAuditEvent) => void) | null
  readonly #events: ProxyAuditEvent[] = []

  constructor(opts: CredentialProxyOptions) {
    this.#source = opts.source
    this.#defaultQuota = opts.defaultQuota ?? DEFAULT_PROXY_QUOTA
    this.#defaultTtlMs = opts.defaultTtlMs ?? DEFAULT_PROXY_TTL_MS
    this.#now = opts.now ?? ((): Date => new Date())
    this.#onEvent = opts.onEvent ?? null
    if (!Number.isInteger(this.#defaultQuota) || this.#defaultQuota < 1 || this.#defaultQuota > MAX_PROXY_QUOTA) {
      throw new SelfImpulseError('INVALID_INPUT', `default quota must be 1..${MAX_PROXY_QUOTA}`)
    }
    if (!Number.isInteger(this.#defaultTtlMs) || this.#defaultTtlMs < 1000 || this.#defaultTtlMs > MAX_PROXY_TTL_MS) {
      throw new SelfImpulseError('INVALID_INPUT', `default TTL must be between 1s and 24h`)
    }
    this.#ledger = new AtomicJsonFile<ProxyGrant[]>(
      join(opts.storeDir, 'proxy-grants.json'),
      (raw: unknown): ProxyGrant[] => {
        const parsed = zProxyGrant.array().safeParse(raw)
        if (!parsed.success) {
          throw new SelfImpulseError('INVALID_INPUT', 'proxy grant ledger failed validation', {
            details: { issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) }
          })
        }
        return parsed.data
      },
      (): ProxyGrant[] => []
    )
    this.#storeDir = opts.storeDir
  }

  /**
   * Issues a new grant for `handle` usable at `domains` with an optional
   * quota and TTL (falling back to the constructor defaults). A handle may
   * have at most one *live* grant; re-issuing over a live grant is a
   * conflict, while expired or revoked grants are replaced.
   */
  async issueGrant(
    handle: string,
    domains: string[],
    opts: { quota?: number; ttlMs?: number } = {}
  ): Promise<ProxyGrant> {
    assertHandle(handle)
    if (!Array.isArray(domains) || domains.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'issueGrant: at least one destination domain is required')
    }
    const normalizedDomains: string[] = []
    for (const d of domains) {
      const trimmed = d.trim().toLowerCase()
      if (!isValidDomain(trimmed)) {
        throw new SelfImpulseError('INVALID_INPUT', `issueGrant: '${String(d)}' is not a valid domain`)
      }
      if (!normalizedDomains.includes(trimmed)) normalizedDomains.push(trimmed)
    }
    const quota = opts.quota ?? this.#defaultQuota
    if (!Number.isInteger(quota) || quota < 1 || quota > MAX_PROXY_QUOTA) {
      throw new SelfImpulseError('INVALID_INPUT', `issueGrant: quota must be an integer 1..${MAX_PROXY_QUOTA}`)
    }
    const ttlMs = opts.ttlMs ?? this.#defaultTtlMs
    if (!Number.isInteger(ttlMs) || ttlMs < 1000 || ttlMs > MAX_PROXY_TTL_MS) {
      throw new SelfImpulseError('INVALID_INPUT', 'issueGrant: TTL must be between 1s and 24h')
    }
    const now = this.#now()
    const grants = await this.#ledger.mutate((existing: ProxyGrant[]): ProxyGrant[] => {
      const live = existing.find(
        (g) => g.handle === handle && g.revokedAt === null && this.#now().getTime() < new Date(g.expiresAt).getTime()
      )
      if (live !== undefined) {
        throw new SelfImpulseError(
          'CONFLICT',
          `a live grant already exists for handle '${handle}' — revoke or let it expire first`,
          { details: { expiresAt: live.expiresAt, used: live.used, quota: live.quota } }
        )
      }
      const grant: ProxyGrant = {
        handle,
        domains: normalizedDomains,
        quota,
        used: 0,
        expiresAt: new Date(now.getTime() + ttlMs).toISOString(),
        revokedAt: null
      }
      this.#emit({ type: 'issued', at: now.toISOString(), handle, domains: normalizedDomains, quota, expiresAt: grant.expiresAt })
      return [...existing.filter((g) => g.handle !== handle), grant]
    })
    const issued = grants.find((g) => g.handle === handle)
    if (issued === undefined) {
      throw new SelfImpulseError('INTERNAL', 'credential proxy: issued grant did not persist')
    }
    return issued
  }

  /**
   * Uses a grant on behalf of the caller: validates the four gates (exists,
   * not revoked, not expired, destination confined) and the quota, fetches
   * the material through the injected source, increments the ledger, and
   * returns the material **to the caller side only**. The sandbox that
   * requested the operation never sees the returned header/value pair.
   */
  async use(handle: string, destination: string): Promise<ProxyCredentialMaterial> {
    assertHandle(handle)
    const domain = normalizeDestination(destination)
    const now = this.#now()
    const current = await this.#ledger.read()
    const grant = current.find((g) => g.handle === handle)
    if (grant === undefined) {
      this.#deny(handle, destination, `no grant was ever issued for handle '${handle}'`)
      throw new SelfImpulseError('VAULT_ENTRY_NOT_FOUND', `credential proxy: no grant for handle '${handle}'`)
    }
    if (grant.revokedAt !== null) {
      this.#deny(handle, destination, 'grant was revoked')
      throw new SelfImpulseError('CAPABILITY_EXPIRED', `credential proxy: grant '${handle}' was revoked at ${grant.revokedAt}`)
    }
    if (now.getTime() >= new Date(grant.expiresAt).getTime()) {
      this.#deny(handle, destination, `grant expired at ${grant.expiresAt}`)
      throw new SelfImpulseError('CAPABILITY_EXPIRED', `credential proxy: grant '${handle}' expired at ${grant.expiresAt}`)
    }
    if (!grant.domains.some((d) => domainCovers(d, domain))) {
      this.#deny(
        handle,
        destination,
        `destination '${domain}' is outside the granted domains (${grant.domains.join(', ')})`
      )
      throw new SelfImpulseError(
        'CONFINEMENT_DENIED',
        `credential proxy: destination '${domain}' is not covered by grant '${handle}'`
      )
    }
    if (grant.used >= grant.quota) {
      this.#deny(handle, destination, `quota of ${grant.quota} calls exhausted`)
      throw new SelfImpulseError(
        'RATE_LIMITED',
        `credential proxy: grant '${handle}' exhausted its ${grant.quota}-call quota`
      )
    }
    // The source fetch happens in the trusted process; failures propagate
    // without consuming quota.
    const material = await this.#fetchMaterial(handle, destination)
    await this.#ledger.mutate((grants: ProxyGrant[]): ProxyGrant[] => {
      const live = grants.find((g) => g.handle === handle)
      if (live === undefined) {
        throw new SelfImpulseError('VAULT_ENTRY_NOT_FOUND', `credential proxy: grant '${handle}' vanished mid-use`)
      }
      if (live.revokedAt !== null || this.#now().getTime() >= new Date(live.expiresAt).getTime() || live.used >= live.quota) {
        this.#deny(handle, destination, 'grant state changed while fetching material (revoked, expired or exhausted)')
        throw new SelfImpulseError('CAPABILITY_EXPIRED', `credential proxy: grant '${handle}' is no longer usable`)
      }
      this.#emit({
        type: 'used',
        at: this.#now().toISOString(),
        handle,
        destination: domain,
        remainingQuota: live.quota - live.used - 1
      })
      return grants.map((g) => (g.handle === handle ? { ...g, used: g.used + 1 } : g))
    })
    return material
  }

  /** Revokes a grant immediately. Revoking twice is a conflict. */
  async revoke(handle: string): Promise<ProxyGrant> {
    assertHandle(handle)
    const now = this.#now()
    const updated = await this.#ledger.mutate((grants: ProxyGrant[]): ProxyGrant[] => {
      const grant = grants.find((g) => g.handle === handle)
      if (grant === undefined) {
        throw new SelfImpulseError('VAULT_ENTRY_NOT_FOUND', `credential proxy: no grant for handle '${handle}'`)
      }
      if (grant.revokedAt !== null) {
        throw new SelfImpulseError('CONFLICT', `credential proxy: grant '${handle}' is already revoked`)
      }
      this.#emit({ type: 'revoked', at: now.toISOString(), handle })
      return grants.map((g) => (g.handle === handle ? { ...g, revokedAt: now.toISOString() } : g))
    })
    const revoked = updated.find((g) => g.handle === handle)
    if (revoked === undefined || revoked.revokedAt === null) {
      throw new SelfImpulseError('INTERNAL', 'credential proxy: revocation did not persist')
    }
    return revoked
  }

  /** All grants in the ledger (newest last), as persisted. */
  async listGrants(): Promise<ProxyGrant[]> {
    const grants = await this.#ledger.read()
    return [...grants]
  }

  /** The bounded in-memory audit ring (newest last). */
  auditLog(): ProxyAuditEvent[] {
    return [...this.#events]
  }

  /** Creates the store directory if needed (composition-root convenience). */
  async ensureStore(): Promise<void> {
    await mkdir(this.#storeDir, { recursive: true }).catch(() => undefined)
  }

  // -- internals ----------------------------------------------------------

  /** Delegates to the injected source with normalized error surfaces. */
  async #fetchMaterial(handle: string, destination: string): Promise<ProxyCredentialMaterial> {
    let material: ProxyCredentialMaterial
    try {
      material = await this.#source.fetch(handle, destination)
    } catch (e) {
      this.#deny(handle, destination, `credential source failed: ${e instanceof Error ? e.message : String(e)}`)
      if (e instanceof SelfImpulseError) throw e
      throw new SelfImpulseError('INTERNAL', `credential proxy: source fetch failed: ${e instanceof Error ? e.message : String(e)}`)
    }
    if (
      material === null ||
      typeof material !== 'object' ||
      typeof material.header !== 'string' ||
      material.header.length === 0 ||
      typeof material.value !== 'string' ||
      material.value.length === 0
    ) {
      this.#deny(handle, destination, 'credential source returned malformed material')
      throw new SelfImpulseError('INTERNAL', 'credential proxy: source returned malformed material')
    }
    return material
  }

  /** Emits an audit event into the ring and the optional sink. */
  #emit(event: ProxyAuditEvent): void {
    this.#events.push(event)
    if (this.#events.length > AUDIT_RING) this.#events.shift()
    this.#onEvent?.(event)
  }

  /** Denial events share one shape. */
  #deny(handle: string, destination: string, reason: string): void {
    this.#emit({ type: 'denied', at: this.#now().toISOString(), handle, destination, reason })
  }
}

/** Validates a handle: opaque, non-empty, bounded. */
function assertHandle(handle: string): void {
  if (typeof handle !== 'string' || handle.trim().length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'credential proxy: a handle must be a non-empty string')
  }
  if (handle.length > 128) {
    throw new SelfImpulseError('INVALID_INPUT', 'credential proxy: handles are limited to 128 characters')
  }
}

/**
 * Normalizes a destination: bare domain (lower-cased, trailing root dot
 * stripped). Destinations carrying a scheme, port, path or userinfo are
 * rejected — the proxy reasons about domains only.
 */
function normalizeDestination(destination: string): string {
  if (typeof destination !== 'string' || destination.trim().length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'credential proxy: destination must be a non-empty string')
  }
  const d = destination.trim().toLowerCase()
  if (!isValidDomain(d)) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      `credential proxy: destination '${destination}' must be a bare domain (no scheme, port or path)`
    )
  }
  return d.endsWith('.') && d.length > 1 ? d.slice(0, -1) : d
}
