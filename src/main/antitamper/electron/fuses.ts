/**
 * SelfImpulse anti-tamper - Electron fuse hardening plan.
 *
 * Fuses are compile-time bits in the Electron binary, flipped at packaging
 * time (`scripts/afterPack.mjs` owns the actual flip). This module is the
 * typed, auditable form of the same policy plus a verifier:
 *
 *  - `PRODUCTION_FUSE_PLAN` is the canonical table, every value with a reason;
 *  - `verifyFusePlan` compares a reported configuration against it and checks
 *    consistency rules that only fail in combination (e.g. loading only from
 *    an asar while asar integrity validation is off defeats the point);
 *  - `requireFusePlan` is the fail-closed startup variant.
 *
 * Pure data and logic - no Electron import, so it runs in tests, the build
 * script and the app alike.
 */

import { SelfImpulseError } from '@shared/contracts'

export const FUSES_PLAN_VERSION = 1 as const

export type FuseState = 'ON' | 'OFF' | 'UNKNOWN'

export type FuseName =
  | 'RunAsNode'
  | 'EnableCookieEncryption'
  | 'EnableNodeOptionsEnvironmentVariable'
  | 'EnableNodeCliInspectArguments'
  | 'EnableEmbeddedAsarIntegrityValidation'
  | 'OnlyLoadAppFromAsar'
  | 'GrantFileProtocolExtraPrivileges'
  | 'LoadBrowserProcessSpecificV8Snapshot'

export type FuseConfig = Readonly<Partial<Record<FuseName, FuseState>>>

/** Shorthand spellings used by build scripts and docs. */
export const FUSE_ALIASES: Readonly<Record<string, FuseName>> = {
  runAsNode: 'RunAsNode',
  'run-as-node': 'RunAsNode',
  cookieEncryption: 'EnableCookieEncryption',
  'cookie-encryption': 'EnableCookieEncryption',
  nodeOptions: 'EnableNodeOptionsEnvironmentVariable',
  'node-options': 'EnableNodeOptionsEnvironmentVariable',
  nodeCliInspect: 'EnableNodeCliInspectArguments',
  'node-cli-inspect': 'EnableNodeCliInspectArguments',
  asarIntegrity: 'EnableEmbeddedAsarIntegrityValidation',
  'asar-integrity': 'EnableEmbeddedAsarIntegrityValidation',
  onlyLoadAppFromAsar: 'OnlyLoadAppFromAsar',
  'only-load-app-from-asar': 'OnlyLoadAppFromAsar',
  grantFileProtocolExtraPrivileges: 'GrantFileProtocolExtraPrivileges',
  'grant-file-protocol-extra-privileges': 'GrantFileProtocolExtraPrivileges',
  loadBrowserProcessSpecificV8Snapshot: 'LoadBrowserProcessSpecificV8Snapshot',
  'load-browser-process-specific-v8-snapshot': 'LoadBrowserProcessSpecificV8Snapshot'
}

/**
 * The shipped fuse policy, as data. Kept in lockstep with
 * `scripts/afterPack.mjs` by a test that reads both.
 */
export const PRODUCTION_FUSE_PLAN: Readonly<Record<FuseName, FuseState>> = {
  // A binary that runs as plain Node loses every Electron-side protection.
  RunAsNode: 'OFF',
  // Cookies on disk must never sit in plaintext (profile theft).
  EnableCookieEncryption: 'ON',
  // NODE_OPTIONS is an inspector smuggling route into the main process.
  EnableNodeOptionsEnvironmentVariable: 'OFF',
  // --inspect / --inspect-brk command-line entry points.
  EnableNodeCliInspectArguments: 'OFF',
  // Asar integrity: the kernel of the extract -> patch -> repack defense.
  EnableEmbeddedAsarIntegrityValidation: 'ON',
  // Load app code only from the asar; blocks file-swapped entry points.
  OnlyLoadAppFromAsar: 'ON',
  // Not needed: the window is served from app:// (src/main/fileProtocol.ts),
  // never from file://, so file: needs no extra renderer privileges.
  GrantFileProtocolExtraPrivileges: 'OFF',
  // The browser process does not need a separate V8 snapshot.
  LoadBrowserProcessSpecificV8Snapshot: 'OFF'
}

const CRITICAL_FUSES: ReadonlySet<FuseName> = new Set<FuseName>([
  'RunAsNode',
  'EnableNodeOptionsEnvironmentVariable',
  'EnableNodeCliInspectArguments',
  'EnableEmbeddedAsarIntegrityValidation',
  'OnlyLoadAppFromAsar'
])

export interface FusePlanProblem {
  readonly fuse: FuseName | string
  readonly expected: FuseState
  readonly actual: FuseState
  readonly severity: 'critical' | 'warning'
  readonly detail: string
}

export interface FusePlanReport {
  readonly ok: boolean
  readonly problems: readonly FusePlanProblem[]
}

/** Resolves an aliased fuse key to its canonical name, or null. */
export function resolveFuseName(key: string): FuseName | null {
  if (key in PRODUCTION_FUSE_PLAN) return key as FuseName
  return FUSE_ALIASES[key] ?? null
}

/** Verifies a reported fuse configuration against the plan and its rules. */
export function verifyFusePlan(config: Readonly<Record<string, FuseState>>): FusePlanReport {
  const problems: FusePlanProblem[] = []
  const resolved = new Map<FuseName, FuseState>()
  for (const [key, value] of Object.entries(config)) {
    const canonical = resolveFuseName(key)
    if (!canonical) {
      problems.push({
        fuse: key,
        expected: 'UNKNOWN',
        actual: value,
        severity: 'warning',
        detail: `unknown fuse key: ${key}`
      })
      continue
    }
    resolved.set(canonical, value)
  }

  for (const fuse of Object.keys(PRODUCTION_FUSE_PLAN) as FuseName[]) {
    const expected = PRODUCTION_FUSE_PLAN[fuse]
    const actual = resolved.get(fuse) ?? 'UNKNOWN'
    if (actual === expected) continue
    problems.push({
      fuse,
      expected,
      actual,
      severity: CRITICAL_FUSES.has(fuse) ? 'critical' : 'warning',
      detail: `fuse ${fuse} must be ${expected} in a distribution build (got ${actual})`
    })
  }

  // Consistency rules: configurations that pass row-by-row but fail together.
  const runAsNode = resolved.get('RunAsNode')
  const asarOnly = resolved.get('OnlyLoadAppFromAsar')
  const asarIntegrity = resolved.get('EnableEmbeddedAsarIntegrityValidation')
  const nodeOptions = resolved.get('EnableNodeOptionsEnvironmentVariable')
  const inspectArgs = resolved.get('EnableNodeCliInspectArguments')

  if (runAsNode === 'ON') {
    problems.push({
      fuse: 'RunAsNode',
      expected: 'OFF',
      actual: 'ON',
      severity: 'critical',
      detail: 'RunAsNode ON voids every other fuse: the binary runs as plain Node'
    })
  }
  if (asarOnly === 'ON' && asarIntegrity === 'OFF') {
    problems.push({
      fuse: 'EnableEmbeddedAsarIntegrityValidation',
      expected: 'ON',
      actual: 'OFF',
      severity: 'critical',
      detail: 'loading only from the asar without asar integrity still allows extract -> patch -> repack'
    })
  }
  if ((nodeOptions === 'ON' || inspectArgs === 'ON') && runAsNode !== 'ON') {
    problems.push({
      fuse: nodeOptions === 'ON' ? 'EnableNodeOptionsEnvironmentVariable' : 'EnableNodeCliInspectArguments',
      expected: 'OFF',
      actual: 'ON',
      severity: 'critical',
      detail: 'the V8 inspector is reachable: it recovers full source and live state'
    })
  }

  return { ok: problems.length === 0, problems }
}

/** Fail-closed: throws when the reported configuration violates the plan. */
export function requireFusePlan(config: Readonly<Record<string, FuseState>>): void {
  const report = verifyFusePlan(config)
  if (!report.ok) {
    throw new SelfImpulseError('CONFINEMENT_DENIED', 'Electron fuse plan does not meet the production baseline', {
      details: {
        problems: report.problems.map((problem) => ({
          fuse: problem.fuse,
          expected: problem.expected,
          actual: problem.actual,
          severity: problem.severity
        }))
      }
    })
  }
}
