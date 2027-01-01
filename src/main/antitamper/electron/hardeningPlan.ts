/**
 * SelfImpulse anti-tamper - the Electron hardening plan as typed data.
 *
 * One object gathers everything a build or a startup check needs to know about
 * the shell's hardening posture: the fuse table, the Content-Security-Policy,
 * the webPreferences baseline and the IPC allowlist summary - plus the exact
 * wiring instructions for the files that apply them. Keeping it as data means
 * a test can assert the whole posture at once, and a build can emit it as an
 * audit artifact without importing Electron.
 *
 * This module deliberately does not touch `src/main/window.ts` or
 * `src/main/ipc.ts`: it describes the wiring, and those files apply it.
 */

import { CSP_HEADER_NAMES, buildContentSecurityPolicy, inspectCsp, type CspOptions } from './csp'
import { PRODUCTION_FUSE_PLAN, verifyFusePlan, type FuseName, type FuseState } from './fuses'
import { hardenedWebPreferences, checkWebPreferences, type WebPreferencesBaseline } from './webPreferences'
import type { IpcChannelSpec } from './ipc'

export const HARDENING_PLAN_VERSION = 1 as const

/** One concrete change a host file needs in order to apply the plan. */
export interface WiringInstruction {
  /** Path relative to the repository root. */
  readonly target: string
  /** What to change. */
  readonly change: string
  /** Why it matters. */
  readonly reason: string
  /** Copy-ready expression where one is unambiguous. */
  readonly snippet?: string
}

export interface HardeningCspSection {
  readonly policy: string
  readonly auditOk: boolean
  readonly headerName: string
}

export interface HardeningIpcSection {
  readonly channelCount: number
  /** Registered channel names, sorted. */
  readonly channels: readonly string[]
}

export interface HardeningPlan {
  readonly version: number
  readonly fuses: Readonly<Record<FuseName, FuseState>>
  readonly csp: HardeningCspSection
  readonly webPreferences: WebPreferencesBaseline
  /** Null when the baseline window preferences are clean. */
  readonly webPreferencesProblems: readonly string[]
  readonly ipc: HardeningIpcSection
  readonly wiring: readonly WiringInstruction[]
}

export interface HardeningPlanOptions {
  readonly csp?: CspOptions
  /** Channels the preload allowlist will register. */
  readonly ipcChannels?: readonly IpcChannelSpec[]
}

/**
 * Builds the plan and asserts its internal consistency: fuses must pass their
 * own verifier and the generated CSP must pass its own audit. A plan that
 * cannot be applied safely is a bug in configuration, not a runtime state to
 * discover later.
 */
export function buildHardeningPlan(opts: HardeningPlanOptions = {}): HardeningPlan {
  const fuseReport = verifyFusePlan(PRODUCTION_FUSE_PLAN)
  if (!fuseReport.ok) {
    throw new Error(
      'hardening plan: the canonical fuse table fails its own verifier: ' +
        fuseReport.problems.map((problem) => problem.detail).join('; ')
    )
  }
  const policy = buildContentSecurityPolicy(opts.csp)
  const cspAudit = inspectCsp(policy)
  if (!cspAudit.ok) {
    throw new Error(
      'hardening plan: the generated CSP fails its own audit: ' +
        cspAudit.problems
          .filter((problem) => problem.severity === 'critical')
          .map((problem) => problem.detail)
          .join('; ')
    )
  }
  const webPreferences = hardenedWebPreferences()
  const webPrefsReport = checkWebPreferences(webPreferences)
  const channels = (opts.ipcChannels ?? [])
    .map((spec) => spec.channel)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))

  return {
    version: HARDENING_PLAN_VERSION,
    fuses: { ...PRODUCTION_FUSE_PLAN },
    csp: { policy, auditOk: cspAudit.ok, headerName: CSP_HEADER_NAMES.enforce },
    webPreferences,
    webPreferencesProblems: webPrefsReport.problems.map(
      (problem) => `${problem.key}: expected ${String(problem.expected)}, got ${String(problem.actual)}`
    ),
    ipc: { channelCount: channels.length, channels },
    wiring: [
      {
        target: 'src/main/window.ts',
        change:
          'Replace the hand-written webPreferences object in createMainWindow with secureWebPreferences({ preload, spellcheck: true }) from src/main/antitamper/electron/webPreferences.',
        reason:
          'One validated baseline for every window instead of per-call-site literals that drift.',
        snippet:
          "webPreferences: secureWebPreferences({ preload: join(__dirname, '../preload/index.js'), spellcheck: true }).prefs"
      },
      {
        target: 'src/main/index.ts',
        change:
          "On every session, add an onHeadersReceived handler that sets the Content-Security-Policy response header to buildHardeningPlan().csp.policy (keep the renderer index.html meta as the second line).",
        reason:
          'A response header also covers documents the renderer did not author, and cannot be edited out of a built bundle the way a meta tag can.',
        snippet: `session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
  callback({
    responseHeaders: {
      ...details.responseHeaders,
      'Content-Security-Policy': [buildHardeningPlan().csp.policy]
    }
  })
})`
      },
      {
        target: 'src/main/ipc.ts',
        change:
          'Register every ipcMain.handle channel in an IpcChannelRegistry and route renderer payloads through guardIpcInvoke (or the preload-side createIpcBridge) before the handler body runs.',
        reason:
          'Unknown channels, schema mismatches and rate-limit abuse are blocked before they reach privileged code.',
        snippet: 'const bridge = createIpcBridge(registry); const payload = bridge.invoke(channel, raw)'
      },
      {
        target: 'src/main/index.ts',
        change:
          'After the first window exists, create an anti-debug runtime with createAntidebugRuntime({ tripCanary: (id, ctx) => tamperCanary.trip(id, ctx), onLockdown: ... }) and sweep once at startup plus on a slow interval.',
        reason:
          'Inspector flags, run-as-node launches and timing/stack anomalies become canary trips instead of silent certainty.',
        snippet:
          'const runtime = createAntidebugRuntime({ runInitialScan: true, tripCanary: (id, ctx) => tamperCanary.trip(id, ctx) })'
      },
      {
        target: 'scripts/afterPack.mjs',
        change:
          'Keep FUSE_POLICY equal to PRODUCTION_FUSE_PLAN from src/main/antitamper/electron/fuses.ts (the co-located test reads both and fails on drift).',
        reason: 'The build-time flip and the runtime verifier must never disagree.'
      },
      {
        target: 'src/main/index.ts',
        change:
          'At startup in packaged builds, run the manifest verification watchdog: verifyManifestFs(app.getAppPath(), blob, publicKey) via protect({ verify, intervalMs, onViolation }).',
        reason:
          'A repacked asar is detected while the app runs, not only when it is signed.'
      }
    ]
  }
}

/** One-line-per-section human summary for logs and audit reports. */
export function summarizeHardeningPlan(plan: HardeningPlan): string {
  const fuses = Object.entries(plan.fuses)
    .map(([name, state]) => `${name}=${state}`)
    .join(' ')
  return [
    `hardening plan v${plan.version}`,
    `fuses: ${fuses}`,
    `csp: ${plan.csp.auditOk ? 'audited' : 'FAILED'} (${plan.csp.headerName})`,
    `webPreferences: ${plan.webPreferencesProblems.length === 0 ? 'baseline clean' : plan.webPreferencesProblems.join('; ')}`,
    `ipc: ${plan.ipc.channelCount} channel(s)`,
    `wiring: ${plan.wiring.length} instruction(s)`
  ].join('\n')
}
