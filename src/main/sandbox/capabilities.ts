/**
 * SelfImpulse — capability grant algebra (the sandbox's algebraic core).
 *
 * Sandboxed tools never receive ambient authority. Every right they hold is
 * a *grant*: filesystem roots with a read-only / read-write mode, network
 * domains (with subdomain semantics), secret handles (references, never
 * values), and numeric quotas for CPU seconds, memory and wall clock.
 *
 * This file is the pure, total decision algebra over those grants:
 *
 * - `normalizeGrants` — canonicalizes caller-supplied grants: absolute
 *   resolved paths, deduplicated entries, `rw` beating `ro` on the same
 *   root, lower-cased domains, and strictly validated quotas. Malformed
 *   input throws `CAPABILITY_INVALID` — grants are security state, not
 *   best-effort config.
 * - `checkCapability` — the allow/deny decision for one request
 *   (`fs` path + mode, `net` domain, `secret` handle, `cpu` seconds,
 *   `memory` MB). Denials carry a machine-comparable reason.
 * - `mergeGrants` — the union of two grant sets (what two principals can
 *   do together): root-wise union with `rw` winning, domain/handle unions,
 *   and max-of quotas.
 * - `attenuateGrants` — the intersection (what both sides allow): only
 *   paths both sets cover (the deeper root wins), only domains both sets
 *   reach (the more specific wins), shared handles, min-of quotas.
 *
 * Matching rules that matter and are tested exhaustively:
 *
 * - Filesystem containment is *segmental*: a grant for `/work` covers
 *   `/work`, `/work/notes/a.md`, and `/workers`? No — `/workers` is NOT
 *   covered. Raw requests containing any `..` segment are rejected before
 *   resolution (defense in depth: even a request that would resolve inside
 *   a granted root is refused).
 * - Domain matching: a grant for `example.com` covers `example.com` and
 *   any subdomain (`a.example.com`, `x.a.example.com`) but NOT
 *   `example.com.evil.com` — the evil twin — and NOT `notexample.com`.
 *   Grants for subdomains cover themselves and their own subdomains only.
 * - Secret handles match exactly; quotas compare numerically.
 *
 * Everything here is pure (no I/O, no clock) and platform-aware only
 * through `node:path`'s own separator semantics.
 */

import { isAbsolute, relative, resolve, sep } from 'node:path'
import { SelfImpulseError, type CapabilityGrants } from '@shared/sovereign'

/** One filesystem root grant. */
export interface FsGrant {
  path: string
  mode: 'ro' | 'rw'
}

/** Canonical form of a grant set: deduplicated, absolute, sorted. */
export interface NormalizedGrants extends CapabilityGrants {
  fsPaths: FsGrant[]
}

/** The five capability request shapes the algebra decides. */
export type CapabilityRequest =
  | { kind: 'fs'; path: string; mode: 'ro' | 'rw' }
  | { kind: 'net'; domain: string }
  | { kind: 'secret'; handle: string }
  | { kind: 'cpu'; seconds: number }
  | { kind: 'memory'; mb: number }

/** The decision for one request. */
export interface CapabilityDecision {
  allowed: boolean
  /** Machine-stable reason; denials always name the violated grant. */
  reason: string
}

/** Longest accepted path (defensive; paths come from local callers). */
const MAX_PATH_LENGTH = 4096

/** Longest accepted handle. */
const MAX_HANDLE_LENGTH = 128

/** Longest accepted domain (the DNS limit, minus nothing). */
const MAX_DOMAIN_LENGTH = 253

/** Path segments that must never appear in a request's raw form. */
const TRAVERSAL_SEGMENT = '..'

/**
 * True when the two grants describe filesystem paths case-comparably —
 * on POSIX always; drive-letter file systems compare case-insensitively.
 */
function platformCase(p: string): string {
  return sep === '\\' ? p.toLowerCase() : p
}

/**
 * Normalizes one grant set. Throws `CAPABILITY_INVALID` on malformed
 * input: empty paths, relative roots, path traversal inside a *grant* (a
 * grant that walks out of itself is nonsense), bad domains, empty handles
 * and non-positive quotas.
 */
export function normalizeGrants(grants: CapabilityGrants): NormalizedGrants {
  assertGrantShape(grants)
  const fsMap = new Map<string, 'ro' | 'rw'>()
  for (const entry of grants.fsPaths) {
    const abs = resolve(entry.path)
    const previous = fsMap.get(platformCase(abs))
    if (previous === 'rw' || entry.mode === 'rw') {
      fsMap.set(platformCase(abs), 'rw')
    } else {
      fsMap.set(platformCase(abs), 'ro')
    }
  }
  const fsPaths: FsGrant[] = [...fsMap.entries()]
    .map(([path, mode]) => ({ path, mode }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const netDomains = [...new Set(grants.netDomains.map(normalizeDomain))].sort()
  const secretHandles = [...new Set(grants.secretHandles.map((h) => h.trim()))]
    .filter((h) => h.length > 0)
    .sort()
  return {
    fsPaths,
    netDomains,
    secretHandles,
    cpuSeconds: grants.cpuSeconds,
    memoryMb: grants.memoryMb,
    timeoutMs: grants.timeoutMs
  }
}

/** Structural validation of a raw grant set. */
function assertGrantShape(grants: CapabilityGrants): void {
  if (grants === null || typeof grants !== 'object') {
    throw new SelfImpulseError('CAPABILITY_INVALID', 'grants must be an object')
  }
  if (!Array.isArray(grants.fsPaths)) {
    throw new SelfImpulseError('CAPABILITY_INVALID', 'grants.fsPaths must be an array')
  }
  for (const entry of grants.fsPaths) {
    if (entry === null || typeof entry !== 'object') {
      throw new SelfImpulseError('CAPABILITY_INVALID', 'each fs grant must be {path, mode}')
    }
    if (typeof entry.path !== 'string' || entry.path.length === 0) {
      throw new SelfImpulseError('CAPABILITY_INVALID', 'fs grant path must be a non-empty string')
    }
    if (entry.path.length > MAX_PATH_LENGTH) {
      throw new SelfImpulseError('CAPABILITY_INVALID', `fs grant path exceeds ${MAX_PATH_LENGTH} characters`)
    }
    if (entry.mode !== 'ro' && entry.mode !== 'rw') {
      throw new SelfImpulseError('CAPABILITY_INVALID', `fs grant mode must be 'ro' or 'rw', got '${String(entry.mode)}'`)
    }
    if (!isAbsolute(entry.path)) {
      throw new SelfImpulseError('CAPABILITY_INVALID', `fs grant path '${entry.path}' must be absolute`)
    }
    if (hasTraversal(entry.path)) {
      throw new SelfImpulseError('CAPABILITY_INVALID', `fs grant path '${entry.path}' must not contain '..' segments`)
    }
  }
  if (!Array.isArray(grants.netDomains)) {
    throw new SelfImpulseError('CAPABILITY_INVALID', 'grants.netDomains must be an array')
  }
  for (const domain of grants.netDomains) {
    if (typeof domain !== 'string' || !isValidDomain(domain)) {
      throw new SelfImpulseError('CAPABILITY_INVALID', `net grant domain '${String(domain)}' is not a valid domain name`)
    }
  }
  if (!Array.isArray(grants.secretHandles)) {
    throw new SelfImpulseError('CAPABILITY_INVALID', 'grants.secretHandles must be an array')
  }
  for (const handle of grants.secretHandles) {
    if (typeof handle !== 'string' || handle.trim().length === 0) {
      throw new SelfImpulseError('CAPABILITY_INVALID', 'secret handles must be non-empty strings')
    }
    if (handle.length > MAX_HANDLE_LENGTH) {
      throw new SelfImpulseError('CAPABILITY_INVALID', `secret handle exceeds ${MAX_HANDLE_LENGTH} characters`)
    }
  }
  if (typeof grants.cpuSeconds !== 'number' || !Number.isFinite(grants.cpuSeconds) || grants.cpuSeconds <= 0) {
    throw new SelfImpulseError('CAPABILITY_INVALID', 'grants.cpuSeconds must be a positive number')
  }
  if (!Number.isInteger(grants.memoryMb) || grants.memoryMb <= 0) {
    throw new SelfImpulseError('CAPABILITY_INVALID', 'grants.memoryMb must be a positive integer')
  }
  if (!Number.isInteger(grants.timeoutMs) || grants.timeoutMs <= 0) {
    throw new SelfImpulseError('CAPABILITY_INVALID', 'grants.timeoutMs must be a positive integer')
  }
}

/**
 * Decides one capability request against one grant set. Grants are
 * normalized internally, so callers may pass raw or canonical sets.
 * The decision is total: every malformed request is a denial with a
 * precise reason, never a throw (policy questions deny, they do not
 * crash) — except that a malformed *grant set* still throws, because a
 * broken grant set is a programming error, not a policy question.
 */
export function checkCapability(grants: CapabilityGrants, request: CapabilityRequest): CapabilityDecision {
  const normalized = normalizeGrants(grants)
  switch (request.kind) {
    case 'fs':
      return checkFs(normalized, request.path, request.mode)
    case 'net':
      return checkNet(normalized, request.domain)
    case 'secret':
      return checkSecret(normalized, request.handle)
    case 'cpu':
      return checkCpu(normalized, request.seconds)
    case 'memory':
      return checkMemory(normalized, request.mb)
    default:
      // The switch is exhaustive over the declared union, so this branch is
      // only reachable when a caller smuggled an unvalidated request shape
      // in (e.g. raw JSON over IPC). The decision stays total: deny, never
      // crash, per the module contract.
      return deny(
        `unknown request kind '${String((request as { kind?: unknown } | null | undefined)?.kind ?? request)}' — requests must be one of fs, net, secret, cpu or memory`
      )
  }
}

/** Filesystem containment + mode check. */
function checkFs(grants: NormalizedGrants, rawPath: string, mode: 'ro' | 'rw'): CapabilityDecision {
  if (typeof rawPath !== 'string' || rawPath.length === 0) {
    return deny(`fs request path must be a non-empty string`)
  }
  if (rawPath.length > MAX_PATH_LENGTH) {
    return deny(`fs request path exceeds ${MAX_PATH_LENGTH} characters`)
  }
  if (hasTraversal(rawPath)) {
    return deny(`fs request '${rawPath}' contains a '..' segment — path traversal is rejected before resolution`)
  }
  if (!isAbsolute(rawPath)) {
    return deny(`fs request '${rawPath}' must be an absolute path`)
  }
  const requested = resolve(rawPath)
  const needed = mode === 'rw' ? 'rw' : 'ro'
  /* Every covering grant is considered, not just the first: a read-only
   * ancestor (sorted first) must not shadow a deeper rw grant. The denial
   * message keeps the most specific read-only root that covered the request. */
  let readOnlyCover: FsGrant | null = null
  for (const grant of grants.fsPaths) {
    if (!isPathWithin(grant.path, requested)) continue
    if (needed === 'ro' || grant.mode === 'rw') {
      return allow(`covered by ${grant.mode} grant on ${grant.path}`)
    }
    if (readOnlyCover === null || grant.path.length > readOnlyCover.path.length) {
      readOnlyCover = grant
    }
  }
  if (readOnlyCover !== null) {
    return deny(`write to '${rawPath}' needs an 'rw' grant but '${readOnlyCover.path}' is read-only`)
  }
  if (grants.fsPaths.length === 0) {
    return deny('no filesystem grants were issued for this sandbox')
  }
  return deny(`'${rawPath}' is outside every granted root (${describeRoots(grants)})`)
}

/** Domain matching with subdomain semantics (and evil-twin rejection). */
function checkNet(grants: NormalizedGrants, rawDomain: string): CapabilityDecision {
  if (typeof rawDomain !== 'string' || rawDomain.trim().length === 0) {
    return deny('net request domain must be a non-empty string')
  }
  if (!isValidDomain(rawDomain)) {
    return deny(`net request '${rawDomain}' is not a valid domain name`)
  }
  const requested = normalizeDomain(rawDomain)
  for (const grant of grants.netDomains) {
    if (domainCovers(grant, requested)) {
      return allow(`covered by domain grant '${grant}'`)
    }
  }
  if (grants.netDomains.length === 0) {
    return deny('no network domains were granted — the sandbox is air-gapped')
  }
  return deny(`domain '${requested}' is outside every granted domain (${grants.netDomains.join(', ')})`)
}

/** Exact-handle secret check. */
function checkSecret(grants: NormalizedGrants, rawHandle: string): CapabilityDecision {
  if (typeof rawHandle !== 'string' || rawHandle.trim().length === 0) {
    return deny('secret request handle must be a non-empty string')
  }
  if (rawHandle.length > MAX_HANDLE_LENGTH) {
    return deny(`secret handle exceeds ${MAX_HANDLE_LENGTH} characters`)
  }
  if (grants.secretHandles.includes(rawHandle.trim())) {
    return allow(`handle '${rawHandle.trim()}' is granted`)
  }
  return deny(`secret handle '${rawHandle}' was not granted (granted: ${grants.secretHandles.length === 0 ? 'none' : grants.secretHandles.join(', ')})`)
}

/** CPU quota check. */
function checkCpu(grants: NormalizedGrants, seconds: number): CapabilityDecision {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) {
    return deny('cpu request must be a positive number of seconds')
  }
  if (seconds <= grants.cpuSeconds) {
    return allow(`cpu budget of ${grants.cpuSeconds}s covers ${seconds}s`)
  }
  return deny(`cpu request ${seconds}s exceeds the ${grants.cpuSeconds}s budget`)
}

/** Memory quota check. */
function checkMemory(grants: NormalizedGrants, mb: number): CapabilityDecision {
  if (typeof mb !== 'number' || !Number.isFinite(mb) || mb <= 0) {
    return deny('memory request must be a positive number of megabytes')
  }
  if (mb <= grants.memoryMb) {
    return allow(`memory ceiling of ${grants.memoryMb}MB covers ${mb}MB`)
  }
  return deny(`memory request ${mb}MB exceeds the ${grants.memoryMb}MB ceiling`)
}

/**
 * The union of two grant sets. Quotas take the maximum (what either side
 * may do, either side can), domains and handles are the set union, and
 * filesystem roots merge root-wise with `rw` winning over `ro` for the
 * same root (a strictly stronger grant subsumes a weaker one).
 */
export function mergeGrants(a: CapabilityGrants, b: CapabilityGrants): NormalizedGrants {
  const na = normalizeGrants(a)
  const nb = normalizeGrants(b)
  const fsMap = new Map<string, FsGrant>()
  for (const grant of [...na.fsPaths, ...nb.fsPaths]) {
    const key = platformCase(grant.path)
    const existing = fsMap.get(key)
    if (!existing) {
      fsMap.set(key, grant)
      continue
    }
    fsMap.set(key, {
      path: grant.path,
      mode: existing.mode === 'rw' || grant.mode === 'rw' ? 'rw' : 'ro'
    })
  }
  return {
    fsPaths: [...fsMap.values()].sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0)),
    netDomains: [...new Set([...na.netDomains, ...nb.netDomains])].sort(),
    secretHandles: [...new Set([...na.secretHandles, ...nb.secretHandles])].sort(),
    cpuSeconds: Math.max(na.cpuSeconds, nb.cpuSeconds),
    memoryMb: Math.max(na.memoryMb, nb.memoryMb),
    timeoutMs: Math.max(na.timeoutMs, nb.timeoutMs)
  }
}

/**
 * The intersection (attenuation) of two grant sets: only what *both*
 * sides allow survives.
 *
 * - Filesystem: for every pair of roots where one covers the other, the
 *   deeper root survives with the tighter mode of the two. Disjoint roots
 *   disappear.
 * - Domains: for every pair where one covers the other (a grant for
 *   `example.com` covers `a.example.com`), the more specific survives.
 *   Unrelated domains disappear — including the evil twin, which no
 *   intersection can legitimize.
 * - Handles: set intersection. Quotas: minimum.
 */
export function attenuateGrants(a: CapabilityGrants, b: CapabilityGrants): NormalizedGrants {
  const na = normalizeGrants(a)
  const nb = normalizeGrants(b)
  const fsResults: FsGrant[] = []
  for (const ga of na.fsPaths) {
    for (const gb of nb.fsPaths) {
      if (isPathWithin(ga.path, gb.path)) {
        // ga covers gb — only the deeper root (gb) is reachable by both sides.
        fsResults.push({ path: gb.path, mode: tighterMode(ga.mode, gb.mode) })
      } else if (isPathWithin(gb.path, ga.path)) {
        // gb covers ga — only the deeper root (ga) is reachable by both sides.
        fsResults.push({ path: ga.path, mode: tighterMode(ga.mode, gb.mode) })
      }
    }
  }
  const domains: string[] = []
  for (const da of na.netDomains) {
    for (const db of nb.netDomains) {
      if (domainCovers(da, db)) {
        domains.push(db)
      } else if (domainCovers(db, da)) {
        domains.push(da)
      }
    }
  }
  const fsPaths = dedupeNestedRoots(
    [...new Map(fsResults.map((g) => [platformCase(g.path), g] as const)).values()].sort((x, y) =>
      x.path < y.path ? -1 : x.path > y.path ? 1 : 0
    )
  )
  return {
    fsPaths,
    netDomains: [...new Set(domains)].sort(),
    secretHandles: na.secretHandles
      .filter((h) => nb.secretHandles.includes(h))
      .sort(),
    cpuSeconds: Math.min(na.cpuSeconds, nb.cpuSeconds),
    memoryMb: Math.min(na.memoryMb, nb.memoryMb),
    timeoutMs: Math.min(na.timeoutMs, nb.timeoutMs)
  }
}

/** The tighter of two modes. */
function tighterMode(a: 'ro' | 'rw', b: 'ro' | 'rw'): 'ro' | 'rw' {
  return a === 'ro' || b === 'ro' ? 'ro' : 'rw'
}

/**
 * Drops roots that are strictly covered by another kept root with an
 * equal-or-stronger mode (keeps the results minimal without losing reach).
 */
function dedupeNestedRoots(roots: FsGrant[]): FsGrant[] {
  const kept: FsGrant[] = []
  for (const candidate of roots) {
    const subsumed = kept.some(
      (k) => (k.mode === 'rw' || candidate.mode === 'ro') && k.path !== candidate.path && isPathWithin(k.path, candidate.path)
    )
    if (!subsumed) kept.push(candidate)
  }
  // A second pass in reverse order handles the case where the covering
  // root appears after the covered one.
  const final: FsGrant[] = []
  for (let i = kept.length - 1; i >= 0; i--) {
    const candidate = kept[i] as FsGrant
    const subsumed = final.some(
      (k) => (k.mode === 'rw' || candidate.mode === 'ro') && k.path !== candidate.path && isPathWithin(k.path, candidate.path)
    )
    if (!subsumed) final.unshift(candidate)
  }
  return final
}

/**
 * Segmental filesystem containment: `child` is within `parent` when they
 * are equal or `parent` is a proper path-prefix on segment boundaries
 * (`/work` covers `/work/a`, never `/workers`). Both inputs must already
 * be absolute and resolved.
 */
export function isPathWithin(parent: string, child: string): boolean {
  if (platformCase(parent) === platformCase(child)) return true
  const rel = relative(parent, child)
  if (rel === '') return true
  if (rel === TRAVERSAL_SEGMENT || rel.startsWith(`..${sep}`)) return false
  return !isAbsolute(rel)
}

/**
 * Domain coverage: `candidate` matches `grantDomain` when they are equal
 * or `candidate` is a subdomain — `a.example.com` and `x.a.example.com`
 * match a grant for `example.com`; the evil twin `example.com.evil.com`
 * matches nothing. Both inputs must already be normalized.
 */
export function domainCovers(grantDomain: string, candidate: string): boolean {
  if (candidate === grantDomain) return true
  return candidate.endsWith(`.${grantDomain}`)
}

/** Lower-cases and trims a domain, stripping a single trailing root dot. */
function normalizeDomain(domain: string): string {
  const trimmed = domain.trim().toLowerCase()
  if (trimmed.endsWith('.') && trimmed.length > 1) {
    return trimmed.slice(0, -1)
  }
  return trimmed
}

/**
 * Strict RFC-1035-style validation: 1..253 characters, dot-separated
 * labels of 1..63 characters, each label alphanumeric or hyphen, no
 * leading/trailing hyphen, no protocol, port, path or spaces. A single
 * leading wildcard label `*` is accepted as a grant-side convenience and
 * matches nothing on the request side (requests for `*` never make
 * sense; grants for it cover only themselves).
 */
export function isValidDomain(domain: string): boolean {
  if (typeof domain !== 'string') return false
  const d = normalizeDomain(domain)
  if (d.length === 0 || d.length > MAX_DOMAIN_LENGTH) return false
  if (d.includes(' ') || d.includes('/') || d.includes(':') || d.includes('\\')) return false
  if (d === '*') return false
  const labels = d.split('.')
  for (let i = 0; i < labels.length; i++) {
    const label = labels[i] as string
    if (i === 0 && label === '*') continue
    if (label.length === 0 || label.length > 63) return false
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label)) return false
  }
  return true
}

/** True when a raw path contains a `..` segment (shared defense-in-depth rule). */
export function hasTraversalSegment(p: string): boolean {
  return p.split(/[\\/]/).includes(TRAVERSAL_SEGMENT)
}

/** True when a raw path contains a `..` segment. */
function hasTraversal(p: string): boolean {
  return hasTraversalSegment(p)
}

/** Denial helper. */
function deny(reason: string): CapabilityDecision {
  return { allowed: false, reason }
}

/** Allowance helper. */
function allow(reason: string): CapabilityDecision {
  return { allowed: true, reason }
}

/** Short human summary of the granted roots (for denial reasons). */
function describeRoots(grants: NormalizedGrants): string {
  return grants.fsPaths.map((g) => `${g.path} (${g.mode})`).join(', ')
}
