import { createHash, randomBytes } from 'node:crypto'
import type { VaultStore } from './vaultStore'

export type HttpVerb = 'GET' | 'HEAD' | 'OPTIONS' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' | 'DNS'

/**
 * Deterministic OTP, 2FA code, magic-link, and bearer-token stripper.
 * Runs in host code BEFORE untrusted text enters LLM context.
 */
export function stripSensitiveTokens(text: string): string {
  return text
    .replace(/\b((?:Bearer|Basic|Token|ApiKey)\s+)[A-Za-z0-9\-._~+/]+=*/gi, '$1[REDACTED_TOKEN]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16})\b/g, '[REDACTED_TOKEN]')
    .replace(/\bhttps?:\/\/[^\s]*(?:token|magic|otp|code|auth|jwt|ticket|secret|key)=[^\s&]+/gi, '[REDACTED_AUTH_LINK]')
    .replace(
      /\b(?:OTP|2FA|verification code|passcode|security code|one-time code|PIN)\s*(?:is\s*)?[:#-]?\s*\d{3,4}[ -]?\d{3,4}\b/gi,
      '[REDACTED_OTP]'
    )
}

function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map((item) => canonicalStringify(item)).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalStringify(v)}`).join(',')}}`
}

/** One content-free record of provenance ingestion: labels only, never the
 *  bytes they came from. */
export interface TaintLedgerEntry {
  labels: string[]
  scope?: string
  at: string
}

/** Anything that can receive a tool result's taint labels. The process ledger
 *  is the production sink; the governed dispatch path takes one so a test can
 *  observe the recording - or break it and prove the fail-closed path. */
export interface TaintSink {
  record(labels: readonly string[], options?: { scope?: string; at?: string }): void
}

const MAX_LEDGER_ENTRIES = 512

/**
 * The process-wide taint ledger every `TaintEgressGuard` consults.
 *
 * The guard's own flag is sticky and per-instance, and that is unchanged.
 * This ledger is where provenance ingestion (web, file and tool results) is
 * recorded, so a guard that never witnessed the ingestion still refuses
 * egress afterwards: a tainted context cannot leave silently just because the
 * fetcher and the egress client hold different guard objects.
 *
 * Semantics mirror the guard exactly: only `UNTRUSTED_*` labels taint, marks
 * are sticky until an explicit `clear`, and `clear` is a deliberate act (a
 * person, a run boundary) - nothing ages out.
 */
export class TaintLedger implements TaintSink {
  private readonly globalLabels = new Map<string, number>()
  private readonly scopedLabels = new Map<string, Map<string, number>>()
  private readonly log: TaintLedgerEntry[] = []

  record(labels: readonly string[], options: { scope?: string; at?: string } = {}): void {
    const clean = [...new Set(labels.filter((label) => typeof label === 'string' && label.trim().length > 0))].sort()
    if (clean.length === 0) return
    const bucket = options.scope ? this.bucketFor(options.scope) : this.globalLabels
    for (const label of clean) bucket.set(label, (bucket.get(label) ?? 0) + 1)
    this.log.push({
      labels: clean,
      ...(options.scope ? { scope: options.scope } : {}),
      at: options.at ?? new Date().toISOString()
    })
    if (this.log.length > MAX_LEDGER_ENTRIES) this.log.splice(0, this.log.length - MAX_LEDGER_ENTRIES)
  }

  private bucketFor(scope: string): Map<string, number> {
    const existing = this.scopedLabels.get(scope)
    if (existing) return existing
    const created = new Map<string, number>()
    this.scopedLabels.set(scope, created)
    return created
  }

  /** True when an `UNTRUSTED_*` label is on record for the scope (or, with no
   *  scope, globally). Mirrors `evaluate`: only `UNTRUSTED_*` taints. */
  isTainted(scope?: string): boolean {
    const hasUntrusted = (labels: Iterable<string>): boolean => {
      for (const label of labels) if (label.startsWith('UNTRUSTED_')) return true
      return false
    }
    if (hasUntrusted(this.globalLabels.keys())) return true
    return scope ? hasUntrusted(this.scopedLabels.get(scope)?.keys() ?? []) : false
  }

  /** Every label on record for the scope, sorted. Informational only. */
  labels(scope?: string): string[] {
    const merged = new Set<string>(this.globalLabels.keys())
    for (const label of scope ? this.scopedLabels.get(scope)?.keys() ?? [] : []) merged.add(label)
    return [...merged].sort()
  }

  /** Explicit clear. With a scope, only that scope; without, everything. */
  clear(scope?: string): void {
    if (scope) {
      this.scopedLabels.delete(scope)
      return
    }
    this.globalLabels.clear()
    this.scopedLabels.clear()
    this.log.length = 0
  }

  /** The bounded recent history, for a governance panel. */
  entries(): readonly TaintLedgerEntry[] {
    return this.log
  }
}

/** The ledger this process's guards consult. */
export const processTaintLedger = new TaintLedger()

/**
 * Non-agentic Taint & All-Verb Egress Proxy.
 * Enforces deny-by-default egress, Airgap Kill-Switch, DNS tunneling checks,
 * and covert query/header/body exfiltration scanning across ALL HTTP verbs + DNS.
 *
 * The guard's own taint is sticky and scoped exactly as before; `isTainted`
 * additionally consults the process ledger so provenance ingested elsewhere
 * (the governed dispatch path) still blocks egress here. The ledger can only
 * add taint - it never clears the guard's own flag.
 */
export class TaintEgressGuard {
  private tainted = false
  private readonly taintedScopes = new Set<string>()
  private airgapped = false
  private readonly allowlist = new Set<string>()

  constructor(
    initialAllowlist: string[] = [],
    private readonly getStore?: () => VaultStore | undefined,
    private readonly ledger: TaintLedger = processTaintLedger
  ) {
    for (const host of initialAllowlist) this.allowlist.add(host.toLowerCase())
    const saved = this.getStore?.()?.getKv<boolean>('airgap_enabled')
    if (typeof saved === 'boolean') this.airgapped = saved
  }

  setAirgap(enabled: boolean): void {
    this.airgapped = enabled
    this.getStore?.()?.setKv('airgap_enabled', enabled)
  }

  isAirgapped(): boolean {
    const saved = this.getStore?.()?.getKv<boolean>('airgap_enabled')
    if (typeof saved === 'boolean') this.airgapped = saved
    return this.airgapped
  }

  evaluate(
    verb: HttpVerb,
    rawUrl: string,
    taints: string[] = ['USER_DIRECT']
  ): { allowed: boolean; reason?: string } {
    try {
      const parsed = new URL(rawUrl)
      if (taints.some((t) => t.startsWith('UNTRUSTED_'))) {
        this.markTainted()
      }
      return this.canEgress(parsed.hostname, verb, { url: rawUrl })
    } catch {
      return { allowed: false, reason: 'Invalid URL' }
    }
  }

  markTainted(scope?: string): void {
    if (scope) this.taintedScopes.add(scope)
    else this.tainted = true
  }

  clearTaint(scope?: string): void {
    if (scope) this.taintedScopes.delete(scope)
    else this.tainted = false
  }

  isTainted(scope?: string): boolean {
    const own = scope ? this.tainted || this.taintedScopes.has(scope) : this.tainted
    return own || this.ledger.isTainted(scope)
  }

  canEgress(
    host: string,
    verb: HttpVerb,
    details: { url?: string; headers?: Record<string, string>; body?: string; scope?: string } = {}
  ): { allowed: boolean; reason?: string } {
    if (this.airgapped) {
      return { allowed: false, reason: `Airgap kill-switch active: blocked ${verb} to "${host}"` }
    }
    const cleanHost = host.trim().toLowerCase().replace(/\.$/, '').split(':')[0] ?? ''
    if (!cleanHost || host.includes('@')) {
      return { allowed: false, reason: `Malformed egress host "${host}"` }
    }
    if (verb === 'DNS') {
      const labels = cleanHost.split('.')
      if (labels.some((l) => l.length > 48) || cleanHost.length > 128) {
        return { allowed: false, reason: `Covert DNS subdomain exfiltration blocked for "${cleanHost}"` }
      }
    }
    const covertPattern = /(?:sk-[A-Za-z0-9_-]{10,}|ghp_[A-Za-z0-9]{12,}|AKIA[0-9A-Z]{12,}|eyJ[A-Za-z0-9_-]{10,}\.|[?&](?:secret|token|key|exfil|leak|data)=)/i
    if (details.url) {
      try {
        const parsed = new URL(details.url)
        if (parsed.username || parsed.password || parsed.hostname.toLowerCase() !== cleanHost) {
          return { allowed: false, reason: `Egress URL host mismatch for "${cleanHost}"` }
        }
      } catch {
        return { allowed: false, reason: `Malformed egress URL for "${cleanHost}"` }
      }
      if (covertPattern.test(details.url)) {
        return { allowed: false, reason: `Covert ${verb} URL exfiltration blocked` }
      }
    }
    if (details.body && covertPattern.test(details.body)) {
      return { allowed: false, reason: `Covert ${verb} body exfiltration blocked` }
    }
    if (details.headers) {
      for (const val of Object.values(details.headers)) {
        if (covertPattern.test(val)) {
          return { allowed: false, reason: `Covert ${verb} header exfiltration blocked` }
        }
      }
    }
    const taskTainted = this.isTainted(details.scope)
    if (taskTainted) {
      if (!this.allowlist.has(cleanHost)) {
        return { allowed: false, reason: `Tainted context blocked ${verb} egress to non-allowlisted host "${cleanHost}"` }
      }
      if (details.url && /[?#]/.test(details.url)) {
        return { allowed: false, reason: `Tainted context blocked ${verb} URL query/fragment to "${cleanHost}"` }
      }
      if (details.body && details.body.trim().length > 0) {
        return { allowed: false, reason: `Tainted context blocked ${verb} request body to "${cleanHost}"` }
      }
      return { allowed: true }
    }
    if (this.allowlist.has(cleanHost)) return { allowed: true }
    return { allowed: false, reason: `Deny-by-default egress blocked ${verb} to "${cleanHost}"` }
  }
}

/**
 * Cryptographic MCP Schema Pinner: hashes canonical tool schemas at install time
 * and refuses silent overwrites or mutated definitions ("rug-pull").
 */
export class McpSchemaPinner {
  private readonly pins = new Map<string, string>()

  constructor(private readonly getStore?: () => VaultStore | undefined) {}

  static hashSchema(schema: unknown): string {
    return createHash('sha256').update(canonicalStringify(schema)).digest('hex')
  }

  private getPin(toolId: string): string | undefined {
    const store = this.getStore?.()
    if (store) {
      const row = store
        .getDatabase()
        .prepare(`SELECT schema_hash FROM mcp_pins WHERE server_id = ?`)
        .get(toolId) as { schema_hash: string } | undefined
      return row?.schema_hash
    }
    return this.pins.get(toolId)
  }

  pin(toolId: string, schema: unknown, options: { allowRepin?: boolean } = {}): string {
    const digest = McpSchemaPinner.hashSchema(schema)
    const existing = this.getPin(toolId)
    if (existing && existing !== digest && !options.allowRepin) {
      throw new Error(`MCP schema rug-pull blocked: "${toolId}" is already pinned`)
    }
    const store = this.getStore?.()
    if (store) {
      store
        .getDatabase()
        .prepare(
          `INSERT INTO mcp_pins (server_id, schema_hash, schema_json, pinned_at) VALUES (?, ?, ?, ?)
           ON CONFLICT(server_id) DO UPDATE SET schema_hash = excluded.schema_hash, schema_json = excluded.schema_json, pinned_at = excluded.pinned_at`
        )
        .run(toolId, digest, canonicalStringify(schema), new Date().toISOString())
    } else {
      this.pins.set(toolId, digest)
    }
    return digest
  }

  verify(toolId: string, schema: unknown): { ok: boolean; expected?: string; actual: string } {
    const actual = McpSchemaPinner.hashSchema(schema)
    const expected = this.getPin(toolId)
    if (!expected) return { ok: false, actual }
    return { ok: expected === actual, expected, actual }
  }
}

export interface SurrogateLease {
  surrogateToken: string
  audience: string
  verb?: HttpVerb
  vault?: 'personal' | 'work'
  singleUse?: boolean
  expiresAtMs: number
}

/**
 * Zero-Standing-Privilege Surrogate Token Broker:
 * Issues <=60-second, audience/verb/vault-restricted surrogate tokens and swaps
 * them for real secrets strictly at the host network boundary.
 */
export class SurrogateTokenBroker {
  private readonly leases = new Map<
    string,
    { secret: string; audience: string; verb?: HttpVerb; vault?: 'personal' | 'work'; singleUse: boolean; expiresAtMs: number }
  >()

  constructor(private readonly getStore?: () => VaultStore | undefined) {}

  issueSurrogate(
    realSecret: string,
    audience: string,
    ttlMs = 60_000,
    nowMs = Date.now(),
    scope: { verb?: HttpVerb; vault?: 'personal' | 'work'; singleUse?: boolean } = {}
  ): SurrogateLease {
    const clampedTtl = Math.max(1, Math.min(60_000, ttlMs))
    const surrogateToken = `SURROGATE_${randomBytes(16).toString('hex')}`
    const expiresAtMs = nowMs + clampedTtl
    const singleUse = scope.singleUse ?? false
    this.leases.set(surrogateToken, {
      secret: realSecret,
      audience: audience.toLowerCase(),
      verb: scope.verb,
      vault: scope.vault,
      singleUse,
      expiresAtMs,
    })
    const store = this.getStore?.()
    if (store) {
      store
        .getDatabase()
        .prepare(
          `INSERT INTO surrogate_audit (id, vault, domain, verb, created_at, expires_at, revoked)
           VALUES (?, ?, ?, ?, ?, ?, 0)`
        )
        .run(
          surrogateToken.slice(0, 26),
          scope.vault ?? 'personal',
          audience.toLowerCase(),
          scope.verb ?? 'ANY',
          new Date(nowMs).toISOString(),
          new Date(expiresAtMs).toISOString()
        )
    }
    return { surrogateToken, audience, verb: scope.verb, vault: scope.vault, singleUse, expiresAtMs }
  }

  redeemAtBoundary(
    surrogateToken: string,
    targetAudience: string,
    nowMs = Date.now(),
    context: { verb?: HttpVerb; vault?: 'personal' | 'work' } = {}
  ): string | null {
    const lease = this.leases.get(surrogateToken)
    if (!lease) return null
    if (nowMs >= lease.expiresAtMs) {
      this.leases.delete(surrogateToken)
      return null
    }
    if (lease.audience !== targetAudience.toLowerCase()) return null
    if (lease.verb && context.verb !== lease.verb) return null
    if (lease.vault && context.vault !== lease.vault) return null
    if (lease.singleUse) this.leases.delete(surrogateToken)
    return lease.secret
  }
}
