/**
 * SelfImpulse — the kernel's privilege rings.
 *
 * Four rings, numerically ordered, lower = more privileged:
 *
 * - `ring0` — kernel: privileged local shell execution, infrastructure
 *   mutation, secret administration, full filesystem reach.
 * - `ring1` — workspace: the standard coworker toolset (workspace files,
 *   memory, skills, model calls, MCP, read-only connectors).
 * - `ring2` — analysis: external communications and OS integration
 *   (network fetch, mail/chat send, GUI automation, clipboard), writes
 *   confined to scratch.
 * - `ring3` — untrusted: web browsing and parsing of untrusted payloads;
 *   air-gapped (no network domains of its own — ring2 brokers fetches),
 *   no shell, writes confined to the sandbox temp directory.
 *
 * Two tables drive enforcement:
 *
 * - `RING_SURFACE_MAP` — the minimum ring that may run each of the
 *   surfaces the agent OS exposes (a *surface* is a gated tool class like
 *   `fs.write.workspace` or `a11y.click`; 46 are pinned here).
 * - the four `RingPolicy` sets — filesystem roots, network domains, shell
 *   and GUI flags, and hard resource ceilings per ring.
 *
 * `checkRingAccess` is the enforcement function: a subject may invoke a
 * surface only when its ring number is ≤ the surface's required ring
 * (structural), the surface family is enabled for that ring (shell, GUI),
 * and any request-scoped operands (filesystem path, network domain) stay
 * inside the ring's roots/domains. Unknown surfaces are denied —
 * everything not explicitly permitted is structurally denied.
 *
 * Node builtins only.
 */

import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { SelfImpulseError, type Ring, type RingPolicy } from '@shared/sovereign'
import { domainCovers, hasTraversalSegment, isPathWithin, isValidDomain } from '../sandbox/capabilities'

/** The rings, most privileged first. */
export const RING_ORDER: readonly Ring[] = ['ring0', 'ring1', 'ring2', 'ring3'] as const

/** Numeric privilege of a ring (lower = more privileged). */
export function ringNumber(ring: Ring): number {
  return RING_ORDER.indexOf(ring)
}

/** The ring for a numeric privilege level. */
export function ringFromNumber(n: number): Ring {
  const ring = RING_ORDER[n]
  if (ring === undefined) {
    throw new SelfImpulseError('INVALID_INPUT', `ring number ${n} does not exist (0..3)`)
  }
  return ring
}

/** Human-readable one-liner for console rendering. */
export function describeRing(ring: Ring): string {
  switch (ring) {
    case 'ring0':
      return 'Kernel — privileged local shell, infrastructure mutation, full filesystem'
    case 'ring1':
      return 'Workspace — standard coworker tools over the data root'
    case 'ring2':
      return 'Analysis — external communications and OS integration'
    case 'ring3':
      return 'Untrusted — air-gapped browsing and untrusted payload parsing'
  }
}

/**
 * The minimum ring required to run each surface. Surfaces follow the
 * `<family>.<verb>` convention used across the agent OS. The table is
 * exhaustive on purpose: a surface absent from it is denied by
 * `checkRingAccess`.
 */
export const RING_SURFACE_MAP: Readonly<Record<string, Ring>> = {
  // ring0 — kernel / infrastructure
  'shell.exec': 'ring0',
  'shell.spawn': 'ring0',
  'fs.read.system': 'ring0',
  'fs.write.system': 'ring0',
  'infra.mutate': 'ring0',
  'secret.read': 'ring0',
  'secret.rotate': 'ring0',
  'subagent.kill': 'ring0',
  'model.admin': 'ring0',
  'fleet.control': 'ring0',
  'db.migrate': 'ring0',
  'net.internal': 'ring0',
  'workspace.destroy': 'ring0',
  // ring1 — workspace
  'fs.read.workspace': 'ring1',
  'fs.write.workspace': 'ring1',
  'workspace.create': 'ring1',
  'memory.read': 'ring1',
  'memory.write': 'ring1',
  'skills.run': 'ring1',
  'model.call': 'ring1',
  'subagent.spawn': 'ring1',
  'mcp.connect': 'ring1',
  'mcp.call': 'ring1',
  'calendar.read': 'ring1',
  'chat.read': 'ring1',
  'search.local': 'ring1',
  // ring2 — analysis / external comms
  'net.fetch': 'ring2',
  'mail.send': 'ring2',
  'chat.send': 'ring2',
  'calendar.write': 'ring2',
  'browser.download': 'ring2',
  'a11y.snapshot': 'ring2',
  'a11y.click': 'ring2',
  'a11y.type': 'ring2',
  'clipboard.read': 'ring2',
  'clipboard.write': 'ring2',
  'desktop.notify': 'ring2',
  'wasm.run': 'ring2',
  'model.vote': 'ring2',
  'artifacts.publish': 'ring2',
  // ring3 — untrusted content
  'browser.open': 'ring3',
  'browser.navigate': 'ring3',
  'mail.parse': 'ring3',
  'file.parse.untrusted': 'ring3',
  'mcp.untrusted.call': 'ring3',
  'wasm.inspect': 'ring3'
}

/** Number of surfaces pinned in the map (guard against accidental shrinkage). */
export const RING_SURFACE_COUNT = Object.keys(RING_SURFACE_MAP).length

/** The ring a surface requires, or `null` when the surface is unknown. */
export function requiredRingFor(surface: string): Ring | null {
  return RING_SURFACE_MAP[surface] ?? null
}

/**
 * Builds the default policy set for all four rings anchored at the real
 * data root and scratch directory. The composition root calls this with
 * the paths from `resolveAppPaths`; the module-level default below calls
 * it with the platform convention (see `defaultDataRoot`, which mirrors
 * `@main/storage/paths` without its filesystem side effects).
 */
export function buildDefaultRingPolicies(roots: {
  workspaces: string
  tmp: string
}): Readonly<Record<Ring, RingPolicy>> {
  const sandboxTmp = join(roots.tmp, 'sandbox')
  const policies: Record<Ring, RingPolicy> = {
    ring0: {
      ring: 'ring0',
      label: 'Kernel — privileged local execution and infrastructure mutation',
      readableRoots: ['/'],
      writableRoots: ['/'],
      netDomains: ['*'],
      shell: true,
      cpuSeconds: 3600,
      memoryMb: 8192,
      gui: true
    },
    ring1: {
      ring: 'ring1',
      label: 'Workspace — standard coworker tools over the data root',
      readableRoots: [roots.workspaces, roots.tmp],
      writableRoots: [roots.workspaces, roots.tmp],
      netDomains: [
        'api.github.com',
        'registry.npmjs.org',
        'api.openai.com',
        'api.anthropic.com',
        'generativelanguage.googleapis.com',
        'api.mistral.ai',
        'api.slack.com',
        'www.googleapis.com'
      ],
      shell: false,
      cpuSeconds: 600,
      memoryMb: 2048,
      gui: false
    },
    ring2: {
      ring: 'ring2',
      label: 'Analysis — external communications and OS integration',
      readableRoots: [roots.workspaces, roots.tmp],
      writableRoots: [roots.tmp],
      netDomains: ['*'],
      shell: false,
      cpuSeconds: 300,
      memoryMb: 1024,
      gui: true
    },
    ring3: {
      ring: 'ring3',
      label: 'Untrusted — air-gapped browsing and untrusted payload parsing',
      readableRoots: [sandboxTmp],
      writableRoots: [sandboxTmp],
      netDomains: [],
      shell: false,
      cpuSeconds: 60,
      memoryMb: 256,
      gui: true
    }
  }
  validateRingPolicies(policies)
  return policies
}

/**
 * The platform default data-root convention, mirrored from
 * `@main/storage/paths` (that module resolves roots as a side effect of
 * directory creation; the ring table needs the same convention without
 * touching the filesystem at import time).
 */
function defaultDataRoot(): string {
  const env = process.env.SELFIMPULSE_DATA_ROOT
  if (typeof env === 'string' && env.trim().length > 0) return env
  const home = homedir()
  switch (process.platform) {
    case 'win32': {
      const appData = process.env.APPDATA
      const base = typeof appData === 'string' && appData.trim().length > 0 ? appData : home
      return join(base, 'SelfImpulse')
    }
    case 'darwin':
      return join(home, 'Library', 'Application Support', 'SelfImpulse')
    default: {
      const xdg = process.env.XDG_DATA_HOME
      const base = typeof xdg === 'string' && xdg.trim().length > 0 ? xdg : join(home, '.local', 'share')
      return join(base, 'SelfImpulse')
    }
  }
}

/** The built-in default policies, anchored at the platform data root. */
export const DEFAULT_RING_POLICIES: Readonly<Record<Ring, RingPolicy>> = buildDefaultRingPolicies({
  workspaces: join(defaultDataRoot(), 'workspaces'),
  tmp: tmpdir()
})

/** Request-scoped operands for an enforcement check. */
export interface RingRequest {
  /** A filesystem path the surface would touch. */
  fsPath?: string
  /** The mode it would touch it in (defaults to `ro`). */
  mode?: 'ro' | 'rw'
  /** A network domain the surface would reach. */
  domain?: string
}

/** The enforcement verdict. */
export interface RingCheckResult {
  allowed: boolean
  /** Machine-stable reason; denials always name the violated constraint. */
  reason: string
  /** The ring of the invoking subject. */
  subjectRing: Ring
  /** The minimum ring the surface demands. */
  requiredRing: Ring
}

/**
 * The structural enforcement check: subject ring must be privileged enough
 * for the surface (ring number ≤ required ring number), the surface family
 * must be enabled for the ring (shell surfaces need `shell`, GUI surfaces
 * need `gui`), and request operands must stay inside the ring's roots and
 * domains. Unknown surfaces are denied — fail closed, always.
 */
export function checkRingAccess(
  subjectRing: Ring,
  surface: string,
  request: RingRequest = {},
  policies: Readonly<Record<Ring, RingPolicy>> = DEFAULT_RING_POLICIES
): RingCheckResult {
  validateRingPolicies(policies)
  const required = requiredRingFor(surface)
  if (required === null) {
    return {
      allowed: false,
      reason: `unknown surface '${surface}' — surfaces not in the ring map are structurally denied`,
      subjectRing,
      requiredRing: 'ring3'
    }
  }
  const policy = policies[subjectRing]
  if (ringNumber(subjectRing) > ringNumber(required)) {
    return {
      allowed: false,
      reason: `surface '${surface}' requires ${required} privilege (subject runs in ${subjectRing}; lower ring numbers are more privileged)`,
      subjectRing,
      requiredRing: required
    }
  }
  if (surface.startsWith('shell.') && !policy.shell) {
    return {
      allowed: false,
      reason: `shell execution is disabled for ${subjectRing}`,
      subjectRing,
      requiredRing: required
    }
  }
  const isGui = surface.startsWith('a11y.') || surface.startsWith('browser.')
  if (isGui && !policy.gui) {
    return {
      allowed: false,
      reason: `GUI automation is disabled for ${subjectRing} (surface '${surface}')`,
      subjectRing,
      requiredRing: required
    }
  }
  if (request.fsPath !== undefined) {
    const pathCheck = checkRingPath(subjectRing, policy, surface, request.fsPath, request.mode ?? 'ro')
    if (pathCheck !== null) return pathCheck
  }
  if (request.domain !== undefined) {
    const domain = request.domain.trim().toLowerCase()
    if (!isValidDomain(domain)) {
      return {
        allowed: false,
        reason: `surface '${surface}' was asked to reach '${String(request.domain)}', which is not a valid domain`,
        subjectRing,
        requiredRing: required
      }
    }
    if (!ringDomainAllowed(policy, domain)) {
      return {
        allowed: false,
        reason: policy.netDomains.length === 0
          ? `surface '${surface}': ${subjectRing} is air-gapped (no network domains)`
          : `surface '${surface}': domain '${domain}' is outside ${subjectRing}'s reachable domains`,
        subjectRing,
        requiredRing: required
      }
    }
  }
  return {
    allowed: true,
    reason: `${subjectRing} may run '${surface}'`,
    subjectRing,
    requiredRing: required
  }
}

/** Path containment for one request operand; `null` when allowed. */
function checkRingPath(
  subjectRing: Ring,
  policy: RingPolicy,
  surface: string,
  fsPath: string,
  mode: 'ro' | 'rw'
): RingCheckResult | null {
  if (typeof fsPath !== 'string' || fsPath.length === 0) {
    return denial(subjectRing, surface, `surface '${surface}' was given an empty path`)
  }
  if (hasTraversalSegment(fsPath)) {
    return denial(
      subjectRing,
      surface,
      `surface '${surface}': path '${fsPath}' contains a '..' segment — rejected before resolution`
    )
  }
  const roots = mode === 'rw' ? policy.writableRoots : policy.readableRoots
  const covered = roots.some((root) => isPathWithin(root, fsPath))
  if (!covered) {
    return denial(
      subjectRing,
      surface,
      mode === 'rw'
        ? `surface '${surface}': path '${fsPath}' is outside ${subjectRing}'s writable roots`
        : `surface '${surface}': path '${fsPath}' is outside ${subjectRing}'s readable roots`
    )
  }
  return null
}

/** Whether a ring may reach a domain (the `*` wildcard means unrestricted). */
export function ringDomainAllowed(policy: RingPolicy, domain: string): boolean {
  if (policy.netDomains.includes('*')) return true
  return policy.netDomains.some((granted) => domainCovers(granted, domain))
}

/** Denial constructor carrying the required ring of the surface. */
function denial(subjectRing: Ring, surface: string, reason: string): RingCheckResult {
  const required = requiredRingFor(surface) ?? 'ring3'
  return { allowed: false, reason, subjectRing, requiredRing: required }
}

/** Resource ceilings for a ring (what a sandbox pinned there may claim). */
export function ceilingsFor(
  ring: Ring,
  policies: Readonly<Record<Ring, RingPolicy>> = DEFAULT_RING_POLICIES
): { cpuSeconds: number; memoryMb: number } {
  validateRingPolicies(policies)
  const policy = policies[ring]
  return { cpuSeconds: policy.cpuSeconds, memoryMb: policy.memoryMb }
}

/**
 * Validates a full policy set: exactly the four rings, non-empty absolute
 * roots, valid domains (or the `*` wildcard), and positive resource
 * ceilings. Throws `INVALID_INPUT` on the first violation found.
 */
export function validateRingPolicies(policies: Readonly<Record<Ring, RingPolicy>>): void {
  for (const ring of RING_ORDER) {
    const policy = policies[ring]
    if (policy === undefined || policy === null) {
      throw new SelfImpulseError('INVALID_INPUT', `ring policies: ${ring} is missing`)
    }
    if (policy.ring !== ring) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `ring policies: entry for ${ring} carries ring '${String(policy.ring)}'`
      )
    }
    if (typeof policy.label !== 'string' || policy.label.trim().length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', `ring policies: ${ring} needs a non-empty label`)
    }
    if (!Array.isArray(policy.readableRoots) || policy.readableRoots.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', `ring policies: ${ring} needs at least one readable root`)
    }
    if (!Array.isArray(policy.writableRoots)) {
      throw new SelfImpulseError('INVALID_INPUT', `ring policies: ${ring} writableRoots must be an array`)
    }
    for (const root of [...policy.readableRoots, ...policy.writableRoots]) {
      if (typeof root !== 'string' || root.length === 0 || root.includes('..')) {
        throw new SelfImpulseError('INVALID_INPUT', `ring policies: ${ring} has an invalid root '${String(root)}'`)
      }
    }
    if (!Array.isArray(policy.netDomains)) {
      throw new SelfImpulseError('INVALID_INPUT', `ring policies: ${ring} netDomains must be an array`)
    }
    for (const domain of policy.netDomains) {
      if (domain === '*') continue
      if (typeof domain !== 'string' || !isValidDomain(domain)) {
        throw new SelfImpulseError(
          'INVALID_INPUT',
          `ring policies: ${ring} carries an invalid network domain '${String(domain)}'`
        )
      }
    }
    if (typeof policy.shell !== 'boolean' || typeof policy.gui !== 'boolean') {
      throw new SelfImpulseError('INVALID_INPUT', `ring policies: ${ring} shell/gui must be booleans`)
    }
    if (typeof policy.cpuSeconds !== 'number' || !Number.isFinite(policy.cpuSeconds) || policy.cpuSeconds <= 0) {
      throw new SelfImpulseError('INVALID_INPUT', `ring policies: ${ring} cpuSeconds must be positive`)
    }
    if (!Number.isInteger(policy.memoryMb) || policy.memoryMb <= 0) {
      throw new SelfImpulseError('INVALID_INPUT', `ring policies: ${ring} memoryMb must be a positive integer`)
    }
  }
}

/**
 * Every surface at or above a ring's privilege — the ring's capability
 * menu, for rendering and linting.
 */
export function surfacesForRing(ring: Ring): string[] {
  const n = ringNumber(ring)
  return Object.entries(RING_SURFACE_MAP)
    .filter(([, required]) => ringNumber(required) >= n)
    .map(([surface]) => surface)
    .sort()
}
