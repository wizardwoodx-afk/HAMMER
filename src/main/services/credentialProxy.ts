/**
 * Credential Proxy — placeholder-based credential injection.
 *
 * Agents and tools only ever see a placeholder (`cred://<ref>`) for a
 * credential. The real secret VALUE lives only in this process's memory:
 * it is never persisted to disk, never logged, never included in an error
 * message or an audit entry, and no method returns it as a standalone
 * value — register()/list() hand back metadata views with no secret field
 * at all. The one moment a value materializes is inject()/injectEnv(),
 * which copy it into the caller's outbound headers/env object at call
 * time, after checking that the calling principal is in the credential's
 * scopes. There is deliberately no getter for a stored value.
 *
 * Fail-closed rules:
 * - a credential must declare at least one scope at registration — there
 *   is no implicit world access;
 * - registering an existing ref refuses instead of overwriting — revoke
 *   the old ref first;
 * - an out-of-scope (or unknown-ref) injection is denied and audited,
 *   never handed the value;
 * - injectEnv() is atomic: every placeholder in the env is scope-checked
 *   before any is replaced, and a failure throws rather than returning a
 *   partially substituted env or silently leaving a placeholder in it.
 */
import { nowIso } from '../util'
import { assertPublicHttpTarget, syncBlockedHostReason } from '../egressGuard'

/* ── Public shapes ───────────────────────────────────────────────────────── */

/** Metadata about a registered credential. Never carries the secret value. */
export interface CredentialRefView {
  ref: string
  label: string
  headerName: string
  scheme: string
  scopes: string[]
  /** Hosts this credential may be sent to (exact host or `*.` suffix); empty = bound to none. */
  allowedHosts: string[]
  createdAt: string
  hasValue: boolean
}

export interface ProxyAuditEntry {
  ts: string
  principalId: string
  ref: string
  action: 'inject' | 'inject_env' | 'deny' | 'revoke' | 'register'
  detail?: string
}

/* ── Typed errors ────────────────────────────────────────────────────────── */

export class CredentialProxyError extends Error {
  override readonly name: string = 'CredentialProxyError'
}

/** The calling principal is not in the credential's scopes. */
export class CredentialScopeError extends CredentialProxyError {
  override readonly name = 'CredentialScopeError'
}

/* ── Internals ───────────────────────────────────────────────────────────── */

const REF_RE = /^[a-z0-9][a-z0-9-_]{1,63}$/i
const PLACEHOLDER_RE = /^cred:\/\/([a-z0-9][a-z0-9-_]{1,63})$/i
const DEFAULT_SCHEME = 'Bearer'
const AUDIT_CAP = 500

/** The ref named by an exact `cred://<ref>` placeholder, else null. */
export function parsePlaceholder(v: string): string | null {
  if (typeof v !== 'string') return null
  const match = PLACEHOLDER_RE.exec(v)
  return match ? match[1]! : null
}

export function isPlaceholderValue(v: string): boolean {
  return parsePlaceholder(v) !== null
}

interface StoredCredential {
  ref: string
  label: string
  headerName: string
  scheme: string
  scopes: string[]
  /** Origin binding for outbound fetch: hosts the secret may be sent to. */
  allowedHosts: string[]
  /** Process-memory only. Never persisted, logged, or put in a view. */
  secretValue: string
  createdAt: string
}

/** One allowed-host entry: a hostname, or `*.domain` for subdomains only. */
const ALLOWED_HOST_RE = /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/

/**
 * Does `hostname` match any allowed-host entry? Exact entries match only
 * themselves; `*.example.com` matches subdomains (a.example.com) but not
 * the apex. Case-insensitive. A bare `*` is never a valid entry (rejected
 * at registration), so nothing here matches everything.
 */
export function credentialHostAllowed(allowedHosts: readonly string[], hostname: string): boolean {
  const host = String(hostname ?? '').trim().toLowerCase().replace(/\.$/, '')
  if (!host) return false
  for (const raw of allowedHosts) {
    const entry = String(raw ?? '').trim().toLowerCase().replace(/\.$/, '')
    if (entry.startsWith('*.')) {
      const suffix = entry.slice(1) // ".example.com"
      if (host.length > suffix.length && host.endsWith(suffix)) return true
    } else if (host === entry) {
      return true
    }
  }
  return false
}

/** Validate + normalize allowed-host entries; throws on any malformed entry. */
function normalizeAllowedHosts(ref: string, allowedHosts?: string[]): string[] {
  if (allowedHosts === undefined) return []
  if (!Array.isArray(allowedHosts)) {
    throw new CredentialProxyError(`Credential Proxy credential "${ref}" allowedHosts must be an array of hostnames.`)
  }
  const normalized: string[] = []
  for (const raw of allowedHosts) {
    const entry = String(raw ?? '').trim().toLowerCase().replace(/\.$/, '')
    if (!ALLOWED_HOST_RE.test(entry)) {
      throw new CredentialProxyError(
        `Credential Proxy credential "${ref}" has an invalid allowed host "${String(raw)}": use a hostname or "*.domain" suffix entry.`
      )
    }
    if (!normalized.includes(entry)) normalized.push(entry)
  }
  return normalized
}

/**
 * Build the public view field by field so the secret cannot leak by
 * accident: CredentialRefView has no value field at all. The view and its
 * scopes copy are frozen so a caller cannot mutate the proxy's metadata.
 */
function toView(entry: StoredCredential): CredentialRefView {
  const view = {
    ref: entry.ref,
    label: entry.label,
    headerName: entry.headerName,
    scheme: entry.scheme,
    scopes: Object.freeze([...entry.scopes]),
    allowedHosts: Object.freeze([...entry.allowedHosts]),
    createdAt: entry.createdAt,
    hasValue: entry.secretValue.length > 0
  }
  // Runtime-frozen above; the public type keeps the plain view shape.
  return Object.freeze(view) as unknown as CredentialRefView
}

/* ── The service ─────────────────────────────────────────────────────────── */

export class CredentialProxy {
  private readonly credentials = new Map<string, StoredCredential>()
  private readonly audit: ProxyAuditEntry[] = []
  private readonly now: () => string

  constructor(opts?: { now?: () => string }) {
    this.now = opts?.now ?? nowIso
  }

  private record(
    action: ProxyAuditEntry['action'],
    principalId: string,
    ref: string,
    detail?: string
  ): void {
    this.audit.push({
      ts: this.now(),
      principalId,
      ref,
      action,
      ...(detail ? { detail } : {})
    })
    while (this.audit.length > AUDIT_CAP) this.audit.shift()
  }

  /**
   * Register a credential under `ref`. The value is held in process memory
   * only. Refuses (fail closed) on a malformed ref, a duplicate ref (an
   * existing credential is never overwritten — revoke it first), empty
   * scopes, or an empty label/header/secret.
   */
  register(input: {
    ref: string
    label: string
    headerName: string
    scheme?: string
    scopes: string[]
    /** Hosts the secret may be sent to. The fetch door refuses unbound credentials. */
    allowedHosts?: string[]
    secretValue: string
  }): CredentialRefView {
    const ref = String(input?.ref ?? '')
    if (!REF_RE.test(ref)) {
      throw new CredentialProxyError(
        `Credential Proxy ref "${ref}" is not valid: a ref must match ${REF_RE.source} (2-64 characters, starting with a letter or digit).`
      )
    }
    if (this.credentials.has(ref)) {
      throw new CredentialProxyError(
        `Credential Proxy already has a credential registered as "${ref}". Registration never overwrites — revoke that ref first if it should be replaced.`
      )
    }
    const label = String(input?.label ?? '').trim()
    if (!label) {
      throw new CredentialProxyError('A Credential Proxy credential needs a label.')
    }
    const headerName = String(input?.headerName ?? '').trim()
    if (!headerName) {
      throw new CredentialProxyError('A Credential Proxy credential needs a header name.')
    }
    const scheme =
      input?.scheme === undefined ? DEFAULT_SCHEME : String(input.scheme).trim()
    if (!scheme) {
      throw new CredentialProxyError(
        'A Credential Proxy credential scheme cannot be empty (omit it for the default, or use "raw" for no prefix).'
      )
    }
    if (
      !Array.isArray(input?.scopes) ||
      input.scopes.length === 0 ||
      input.scopes.some(
        (scope) => typeof scope !== 'string' || !scope.trim()
      )
    ) {
      throw new CredentialProxyError(
        `Credential Proxy credential "${ref}" needs at least one scope (a principal id). Registration fails closed: there is no implicit world access.`
      )
    }
    const allowedHosts = normalizeAllowedHosts(ref, input?.allowedHosts)
    const secretValue =
      typeof input?.secretValue === 'string' ? input.secretValue : ''
    if (!secretValue) {
      throw new CredentialProxyError('A Credential Proxy credential needs the secret value to hold.')
    }
    const entry: StoredCredential = {
      ref,
      label,
      headerName,
      scheme,
      scopes: [...input.scopes],
      allowedHosts,
      secretValue,
      createdAt: this.now()
    }
    this.credentials.set(ref, entry)
    // register/revoke are not principal-scoped calls, so their audit
    // entries carry an empty principalId.
    this.record('register', '', ref)
    return toView(entry)
  }

  /** Metadata views for every registered credential. Never includes values. */
  list(): CredentialRefView[] {
    return [...this.credentials.values()].map(toView)
  }

  has(ref: string): boolean {
    return this.credentials.has(ref)
  }

  /**
   * The placeholder for a registered ref (`cred://<ref>`) — the only form
   * of a credential agents/tools should ever see. Throws
   * CredentialProxyError for an unknown ref: handing out a placeholder for
   * a credential that does not exist would only fail later, obscurely, at
   * injection time.
   */
  placeholder(ref: string): string {
    const key = String(ref ?? '')
    if (!this.credentials.has(key)) {
      throw new CredentialProxyError(
        `Credential Proxy has no credential registered as "${key}", so it cannot hand out a placeholder for it.`
      )
    }
    return `cred://${key}`
  }

  /**
   * Resolve `ref` for `principalId`, auditing 'deny' and throwing when the
   * ref is unknown (CredentialProxyError) or the principal is out of scope
   * (CredentialScopeError). The value is never part of the error or audit.
   */
  private resolveForPrincipal(
    principalId: string,
    ref: string
  ): StoredCredential {
    const entry = this.credentials.get(ref)
    if (!entry) {
      this.record('deny', principalId, ref, 'unknown ref')
      throw new CredentialProxyError(
        `Credential Proxy has no credential registered as "${ref}".`
      )
    }
    if (!entry.scopes.includes(principalId)) {
      this.record('deny', principalId, ref, 'principal not in scope')
      throw new CredentialScopeError(
        `Credential Proxy principal "${principalId}" is not in scope for credential "${ref}".`
      )
    }
    return entry
  }

  /**
   * Return a NEW headers object with the credential's header set —
   * `${scheme} ${value}`, or just the value when the scheme is 'raw'.
   * Audits 'inject' on success and 'deny' (then throws) on failure. The
   * input headers object is never mutated.
   */
  inject(
    principalId: string,
    ref: string,
    headers: Record<string, string>
  ): Record<string, string> {
    const principal = String(principalId ?? '')
    const entry = this.resolveForPrincipal(principal, String(ref ?? ''))
    const value =
      entry.scheme.toLowerCase() === 'raw'
        ? entry.secretValue
        : `${entry.scheme} ${entry.secretValue}`
    this.record('inject', principal, entry.ref)
    return { ...(headers ?? {}), [entry.headerName]: value }
  }

  /**
   * The fetch-door gate: may `principalId` send credential `ref` to
   * `rawUrl`? All of the following must hold, fail-closed with an audit
   * 'deny' otherwise (the secret is never in any error):
   *   - the principal is in the credential's scopes (resolveForPrincipal);
   *   - the credential is host-bound (allowedHosts non-empty) — a secret
   *     registered without hosts cannot be fetched anywhere;
   *   - the URL is http/https with no embedded credentials;
   *   - the host matches an allowed-host entry;
   *   - the target passes the shared egress guard (sync host rules plus
   *     DNS-pinned public-address validation — no loopback, private,
   *     link-local/metadata, or .local/.internal targets).
   * Returns the parsed URL only when every check passes. Callers must
   * still not follow redirects with the credential attached.
   */
  async assertFetchAllowed(principalId: string, ref: string, rawUrl: string): Promise<URL> {
    const principal = String(principalId ?? '')
    const entry = this.resolveForPrincipal(principal, String(ref ?? ''))
    const deny = (detail: string): never => {
      this.record('deny', principal, entry.ref, detail)
      throw new CredentialProxyError(
        `Credential Proxy fetch refused for credential "${entry.ref}": ${detail}`
      )
    }
    if (entry.allowedHosts.length === 0) {
      deny('the credential is not bound to any host — re-register it with allowedHosts before fetching')
    }
    let url: URL
    try {
      url = new URL(String(rawUrl ?? ''))
    } catch {
      return deny('the URL does not parse')
    }
    if (url!.protocol !== 'http:' && url!.protocol !== 'https:') {
      return deny('only http/https URLs can be fetched through the credential proxy')
    }
    if (url!.username || url!.password) {
      return deny('URLs with embedded credentials are refused')
    }
    if (!credentialHostAllowed(entry.allowedHosts, url!.hostname)) {
      return deny(`host "${url!.hostname}" is not in the credential's allowed hosts`)
    }
    /* Loopback is the one private target a registrar may bind DELIBERATELY
       (a local dev API holding its own key): only a loopback LITERAL host
       that is itself an allowed-host entry may pass, and only the egress
       guard's loopback allowance is opened for it. DNS names never get
       this exception — a name that resolves to loopback stays refused,
       which is what stops rebinding SSRF. Private LAN, link-local, and
       metadata targets stay refused even when literally bound. */
    const hostname = url!.hostname.toLowerCase()
    const isLoopbackLiteral =
      hostname === '127.0.0.1' ||
      hostname === '::1' ||
      hostname === 'localhost' ||
      hostname.endsWith('.localhost')
    const explicitlyBound = credentialHostAllowed(entry.allowedHosts, hostname)
    const syncReason = syncBlockedHostReason(url!.href)
    if (syncReason && !(isLoopbackLiteral && explicitlyBound)) {
      return deny('the target host is blocked by the egress guard')
    }
    try {
      await assertPublicHttpTarget(url!.href, undefined, {
        allowLoopback: isLoopbackLiteral && explicitlyBound
      })
    } catch {
      return deny('the target host does not resolve to a public address')
    }
    return url!
  }

  /**
   * Return a NEW env object in which every value that is exactly a
   * registered placeholder (`cred://<ref>`, nothing before or after) is
   * replaced with the raw secret value (no scheme prefix). All other
   * values are left untouched. Scope-checks every placeholder first:
   * fail closed — an out-of-scope principal (CredentialScopeError) or an
   * unregistered placeholder (CredentialProxyError) audits 'deny' and
   * throws, and no partially substituted env is returned or audited as
   * injected. Audits 'inject_env' per replacement.
   */
  injectEnv(
    principalId: string,
    env: Record<string, string>
  ): Record<string, string> {
    const principal = String(principalId ?? '')
    const source = env ?? {}
    // Phase 1: validate every placeholder before substituting any.
    const pending: { key: string; entry: StoredCredential }[] = []
    for (const [key, value] of Object.entries(source)) {
      const ref = parsePlaceholder(value)
      if (ref === null) continue
      pending.push({ key, entry: this.resolveForPrincipal(principal, ref) })
    }
    // Phase 2: substitute into a fresh object, auditing each replacement.
    const out: Record<string, string> = { ...source }
    for (const { key, entry } of pending) {
      out[key] = entry.secretValue
      this.record('inject_env', principal, entry.ref, key)
    }
    return out
  }

  /**
   * Delete a credential and its in-memory value. Returns true when a
   * credential was removed (audited 'revoke'); an unknown ref is a no-op
   * returning false.
   */
  revoke(ref: string): boolean {
    const key = String(ref ?? '')
    if (!this.credentials.delete(key)) return false
    this.record('revoke', '', key)
    return true
  }

  /**
   * A copy of the audit log, oldest first, capped at 500 entries (oldest
   * dropped). Entries never contain secret values.
   */
  auditLog(): ProxyAuditEntry[] {
    return this.audit.map((entry) => Object.freeze({ ...entry }))
  }
}
