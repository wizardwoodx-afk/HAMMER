/**
 * SelfImpulse — hardened boot plan and drift audit.
 *
 * The security posture of the desktop shell is decided in three places that
 * are easy to let drift apart: the Electron fuse wire (flipped at packaging),
 * the renderer's Content-Security-Policy (a meta tag in the app document), and
 * the `webPreferences` of every BrowserWindow. This module keeps the shipped
 * values as typed data, can rebuild them, and audits *actual* values against
 * them so a regression is a named finding instead of a silent default.
 *
 * The baselines mirror this app's real configuration:
 *
 * - fuses: `scripts/afterPack.mjs` `FUSE_POLICY` (8 fuses, verified there);
 * - CSP: `src/renderer/index.html` (the only policy the app document loads);
 * - webPreferences: `src/main/window.ts` `createMainWindow` (every explicit
 *   denial, not just the dangerous defaults).
 *
 * Audits return findings, never throw for drift: a boot check must be able to
 * report every problem at once. `ok` is false exactly when an `error` finding
 * exists (`warn` = hardening gap, `info` = observed difference worth reading).
 */

export type AuditSeverity = 'info' | 'warn' | 'error'

export interface AuditFinding {
  readonly code: string
  readonly severity: AuditSeverity
  readonly detail: string
}

export interface BootAudit {
  readonly ok: boolean
  readonly findings: readonly AuditFinding[]
}

// ---------------------------------------------------------------------------
// Fuses
// ---------------------------------------------------------------------------

/**
 * The fuse names this app's packaging policy names, exactly as Electron's
 * `FuseV1Options` enumerates them. Kept as strings so this runtime module has
 * no build-time dependency on `@electron/fuses`.
 */
export const ELECTRON_FUSES = [
  'RunAsNode',
  'EnableNodeOptionsEnvironmentVariable',
  'EnableNodeCliInspectArguments',
  'OnlyLoadAppFromAsar',
  'EnableEmbeddedAsarIntegrityValidation',
  'GrantFileProtocolExtraPrivileges',
  'EnableCookieEncryption',
  'LoadBrowserProcessSpecificV8Snapshot'
] as const

export type ElectronFuse = (typeof ELECTRON_FUSES)[number]

/**
 * The fuse plan this app ships (`scripts/afterPack.mjs`). `true` means the
 * capability is ENABLED. Every node-as-code-execution hatch is off; asar
 * discipline and cookie encryption are on; the file-protocol privilege
 * grant is off because the renderer is served from `app://`.
 */
export const ELECTRON_FUSE_PLAN: Readonly<Record<ElectronFuse, boolean>> = Object.freeze({
  RunAsNode: false,
  EnableNodeOptionsEnvironmentVariable: false,
  EnableNodeCliInspectArguments: false,
  OnlyLoadAppFromAsar: true,
  EnableEmbeddedAsarIntegrityValidation: true,
  GrantFileProtocolExtraPrivileges: false,
  EnableCookieEncryption: true,
  LoadBrowserProcessSpecificV8Snapshot: false
})

/**
 * Compare a fuse wire read (name -> enabled) against the plan.
 *
 * A planned fuse that is missing from `actual` is an error: "not read" must
 * never be treated as "correct". Fuses present on the wire but absent from
 * the plan are informational — a newer Electron may add fuses nobody has
 * reviewed yet.
 */
export function auditFuses(actual: Readonly<Record<string, boolean>>): BootAudit {
  const findings: AuditFinding[] = []
  for (const fuse of ELECTRON_FUSES) {
    const expected = ELECTRON_FUSE_PLAN[fuse]
    if (!(fuse in actual)) {
      findings.push({
        code: `fuses.${fuse}.missing`,
        severity: 'error',
        detail: `fuse ${fuse} was not read back; expected ${expected ? 'enabled' : 'disabled'}`
      })
      continue
    }
    const observed = actual[fuse]
    if (observed !== expected) {
      findings.push({
        code: `fuses.${fuse}.drift`,
        severity: 'error',
        detail: `fuse ${fuse} is ${observed ? 'enabled' : 'disabled'}; the plan requires ${expected ? 'enabled' : 'disabled'}`
      })
    }
  }
  for (const fuse of Object.keys(actual)) {
    if (!(ELECTRON_FUSES as readonly string[]).includes(fuse)) {
      findings.push({
        code: `fuses.${fuse}.unplanned`,
        severity: 'info',
        detail: `fuse ${fuse} is present on the wire but not in the reviewed plan (value ${String(actual[fuse])})`
      })
    }
  }
  return { ok: findings.every((finding) => finding.severity !== 'error'), findings }
}

// ---------------------------------------------------------------------------
// Content-Security-Policy
// ---------------------------------------------------------------------------

/**
 * The app document's policy, directive for directive, exactly as the renderer
 * ships it. Order is meaningful only for readability; audits compare sources
 * as sets.
 */
export const APP_CSP_DIRECTIVES = {
  'default-src': ["'self'"],
  'script-src': ["'self'"],
  'style-src': ["'self'", "'unsafe-inline'"],
  'img-src': ["'self'", 'data:', 'blob:', 'selfimpulse-file:'],
  'font-src': ["'self'", 'data:'],
  'connect-src': ["'self'", 'selfimpulse-file:'],
  'frame-src': ['selfimpulse-file:'],
  'media-src': ["'self'", 'blob:', 'selfimpulse-file:'],
  'object-src': ["'none'"],
  'base-uri': ["'none'"],
  'form-action': ["'none'"],
  'worker-src': ["'self'"]
} as const satisfies Record<string, readonly string[]>

export type CspDirective = keyof typeof APP_CSP_DIRECTIVES

export type CspTable = Readonly<Record<string, readonly string[]>>

/** Serialize a directive table in insertion order. */
export function serializeCsp(table: CspTable): string {
  return Object.entries(table)
    .map(([directive, sources]) => `${directive}${sources.length > 0 ? ` ${sources.join(' ')}` : ''}`)
    .join('; ')
}

/** The app CSP as one string; equals the shipped meta tag content. */
export const APP_CSP: string = serializeCsp(APP_CSP_DIRECTIVES)

/** Tokens that are never valid in a policy this app builds. */
const BANNED_CSP_TOKENS: ReadonlySet<string> = new Set([
  '*',
  'http:',
  'https:',
  'unsafe-eval',
  "'unsafe-eval'",
  'data:'
])

/**
 * Rebuild the policy, optionally allowing extra connect-src hosts (an API the
 * shell legitimately talks to). Extra hosts are validated, never trusted
 * verbatim, and the wildcard/scheme-wide tokens are refused.
 */
export function buildAppCsp(options: { extraConnectSources?: readonly string[] } = {}): string {
  const extras = options.extraConnectSources ?? []
  if (extras.length === 0) return APP_CSP
  const table: Record<string, readonly string[]> = {}
  for (const [directive, sources] of Object.entries(APP_CSP_DIRECTIVES)) {
    table[directive] = [...sources]
  }
  table['connect-src'] = [...(table['connect-src'] ?? []), ...extras.map(assertConnectSource)]
  return serializeCsp(table)
}

const CONNECT_SOURCE = /^(?:https|wss):\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?$/i

/** A connect-src addition must be one concrete https/wss origin. */
function assertConnectSource(source: string): string {
  if (typeof source !== 'string' || !CONNECT_SOURCE.test(source) || BANNED_CSP_TOKENS.has(source)) {
    throw new Error(
      `connect-src additions must be one concrete https:// or wss:// origin (got ${JSON.stringify(source)})`
    )
  }
  return source
}

export interface ParsedCsp {
  readonly directives: Readonly<Record<string, readonly string[]>>
  /** Directives that appeared more than once (the browser keeps the first). */
  readonly duplicates: readonly string[]
}

/** Parse a policy string into directive -> sources, preserving first occurrence. */
export function parseCsp(policy: string): ParsedCsp {
  const directives: Record<string, readonly string[]> = {}
  const duplicates: string[] = []
  for (const chunk of policy.split(';')) {
    const tokens = chunk.trim().split(/\s+/).filter(Boolean)
    if (tokens.length === 0) continue
    const name = (tokens[0] ?? '').toLowerCase()
    const sources = tokens.slice(1)
    if (name in directives) {
      duplicates.push(name)
      continue
    }
    directives[name] = sources
  }
  return { directives, duplicates }
}

/** Tokens that make script execution injectable. */
const SCRIPT_HAZARDS: ReadonlySet<string> = new Set([
  '*',
  'http:',
  'https:',
  'data:',
  'blob:',
  "'unsafe-inline'",
  "'unsafe-eval'"
])

function sameSources(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  const setA = new Set(a)
  return b.every((source) => setA.has(source))
}

/**
 * Audit a policy against the app baseline and against CSP hazards.
 *
 * Baseline drift: a missing directive is an error for the load-bearing four
 * (`default-src`, `script-src`, `object-src`, `base-uri`) and a warning for the
 * rest; added or removed sources are warnings either way. Hazards (wildcard /
 * scheme-wide / inline / eval script sources, a missing `object-src 'none'`)
 * are errors regardless of the baseline.
 */
export function auditCsp(policy: string): BootAudit {
  const findings: AuditFinding[] = []
  if (typeof policy !== 'string' || policy.trim().length === 0) {
    return { ok: false, findings: [{ code: 'csp.empty', severity: 'error', detail: 'no CSP was supplied' }] }
  }
  const parsed = parseCsp(policy)
  const actual = parsed.directives

  for (const duplicate of parsed.duplicates) {
    findings.push({
      code: `csp.${duplicate}.duplicate`,
      severity: 'warn',
      detail: `directive ${duplicate} appears more than once; browsers keep the first occurrence`
    })
  }

  const critical: ReadonlySet<string> = new Set(['default-src', 'script-src', 'object-src', 'base-uri'])
  for (const [directive, expected] of Object.entries(APP_CSP_DIRECTIVES)) {
    const observed = actual[directive]
    if (observed === undefined) {
      findings.push({
        code: `csp.${directive}.missing`,
        severity: critical.has(directive) ? 'error' : 'warn',
        detail: `baseline directive ${directive} is absent`
      })
      continue
    }
    if (sameSources(observed, expected)) continue
    const baseline: readonly string[] = expected
    for (const source of baseline) {
      if (!observed.includes(source)) {
        findings.push({
          code: `csp.${directive}.missing-source`,
          severity: 'warn',
          detail: `${directive} lost ${source} (baseline ${baseline.join(' ')})`
        })
      }
    }
    for (const source of observed) {
      if (!baseline.includes(source)) {
        findings.push({
          code: `csp.${directive}.extra-source`,
          severity: 'warn',
          detail: `${directive} gained ${source} (baseline ${baseline.join(' ')})`
        })
      }
    }
  }

  for (const directive of Object.keys(actual)) {
    if (!(directive in APP_CSP_DIRECTIVES)) {
      findings.push({
        code: `csp.${directive}.unplanned`,
        severity: 'info',
        detail: `directive ${directive} is not in the reviewed baseline`
      })
    }
  }

  // Hazards: judged on the effective source list, so a missing script-src
  // cannot hide an unsafe default-src.
  const effectiveScript = actual['script-src'] ?? actual['default-src'] ?? []
  for (const source of effectiveScript) {
    if (SCRIPT_HAZARDS.has(source)) {
      findings.push({
        code: 'csp.script-hazard',
        severity: 'error',
        detail: `script execution admits ${source}`
      })
    }
  }
  const objectSrc = actual['object-src']
  if (objectSrc === undefined || !sameSources(objectSrc, ["'none'"])) {
    findings.push({
      code: 'csp.object-src',
      severity: 'error',
      detail: `object-src must be exactly 'none' (got ${objectSrc?.join(' ') ?? 'nothing'})`
    })
  }
  if (!actual['base-uri']?.includes("'none'")) {
    findings.push({
      code: 'csp.base-uri',
      severity: actual['base-uri'] === undefined ? 'warn' : 'error',
      detail: "base-uri should be 'none' so an injected <base> cannot retarget relative URLs"
    })
  }
  if (!actual['form-action']?.includes("'none'")) {
    findings.push({
      code: 'csp.form-action',
      severity: 'warn',
      detail: "form-action should be 'none'; the app submits no forms to a navigation"
    })
  }

  return { ok: findings.every((finding) => finding.severity !== 'error'), findings }
}

// ---------------------------------------------------------------------------
// webPreferences
// ---------------------------------------------------------------------------

/**
 * The hardened webPreferences baseline, every value explicit. This is exactly
 * what the main window sets; the point of restating a default is that a
 * default is not a guarantee (`webSecurity` is true today, and a future
 * Electron or a stray option could change that silently).
 */
export const HARDENED_WEB_PREFERENCES = {
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  webSecurity: true,
  allowRunningInsecureContent: false,
  experimentalFeatures: false,
  webviewTag: false,
  nodeIntegrationInWorker: false,
  nodeIntegrationInSubFrames: false,
  safeDialogs: true,
  navigateOnDragDrop: false
} as const satisfies Record<string, boolean>

export type HardenedWebPreferences = typeof HARDENED_WEB_PREFERENCES

export interface WebPreferencesAuditOptions {
  /** Require a preload path (the main window's bridge). Default true. */
  readonly requirePreload?: boolean
}

/** Switches in `additionalArguments` that turn a renderer into a debug target. */
const DEBUG_SWITCH = /^--(?:inspect|inspect-brk|remote-debugging|enable-logging)/

/**
 * Audit actual window preferences against the baseline.
 *
 * - A baseline key with the wrong value is an error.
 * - A baseline key that is absent is a warning: Electron's default may agree
 *   today and change tomorrow, which is the whole reason for the baseline.
 * - Extra dangerous options (`enableRemoteModule`, debug switches, arbitrary
 *   Blink features) are checked even though they are not in the baseline.
 */
export function auditWebPreferences(
  actual: Readonly<Record<string, unknown>>,
  options: WebPreferencesAuditOptions = {}
): BootAudit {
  const findings: AuditFinding[] = []
  if (typeof actual !== 'object' || actual === null) {
    return {
      ok: false,
      findings: [{ code: 'webPreferences.invalid', severity: 'error', detail: 'webPreferences must be an object' }]
    }
  }

  for (const [key, expected] of Object.entries(HARDENED_WEB_PREFERENCES)) {
    if (!(key in actual)) {
      findings.push({
        code: `webPreferences.${key}.missing`,
        severity: 'warn',
        detail: `${key} is not stated; relying on the current default of ${String(expected)} is not a guarantee`
      })
      continue
    }
    if (actual[key] !== expected) {
      findings.push({
        code: `webPreferences.${key}.drift`,
        severity: 'error',
        detail: `${key} is ${String(actual[key])}; the baseline requires ${String(expected)}`
      })
    }
  }

  if ((options.requirePreload ?? true) && (typeof actual['preload'] !== 'string' || actual['preload'].length === 0)) {
    findings.push({
      code: 'webPreferences.preload.missing',
      severity: 'warn',
      detail: 'no preload path is set; the window would have no bridge'
    })
  }
  if (actual['enableRemoteModule'] === true) {
    findings.push({
      code: 'webPreferences.enableRemoteModule',
      severity: 'error',
      detail: 'the remote module re-exposes main-process objects to the renderer'
    })
  }
  if (typeof actual['enableBlinkFeatures'] === 'string' && actual['enableBlinkFeatures'].length > 0) {
    findings.push({
      code: 'webPreferences.enableBlinkFeatures',
      severity: 'warn',
      detail: `extra Blink features are enabled: ${actual['enableBlinkFeatures']}`
    })
  }
  const additional = actual['additionalArguments']
  if (Array.isArray(additional)) {
    for (const argument of additional) {
      if (typeof argument === 'string' && DEBUG_SWITCH.test(argument)) {
        findings.push({
          code: 'webPreferences.additionalArguments',
          severity: 'error',
          detail: `debug switch reaches the renderer: ${argument}`
        })
      }
    }
  }

  return { ok: findings.every((finding) => finding.severity !== 'error'), findings }
}

// ---------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------

export interface HardenedBootPlan {
  readonly fuses: Readonly<Record<ElectronFuse, boolean>>
  readonly csp: string
  readonly webPreferences: HardenedWebPreferences
  readonly notes: readonly string[]
}

/** The boot plan this app's configuration amounts to, as one value. */
export function buildHardenedBootPlan(
  options: { extraConnectSources?: readonly string[] } = {}
): HardenedBootPlan {
  return {
    fuses: ELECTRON_FUSE_PLAN,
    csp: buildAppCsp(options),
    webPreferences: HARDENED_WEB_PREFERENCES,
    notes: [
      'Fuses are compile-time bits on the packaged binary; this plan can only be read back and compared, never applied at runtime.',
      'The CSP is the renderer document meta tag; a response header would additionally cover non-document responses.',
      'app.enableSandbox() makes sandbox true for every window; the main window still states it explicitly.',
      'Packaged DevTools are closed both per window and by the global web-contents-created backstop.',
      'webPreferences drift is judged against explicit values, never against Electron defaults.'
    ]
  }
}

/** Actual values to audit; every section is optional so a host can check one at a time. */
export interface BootPlanActuals {
  readonly webPreferences?: Readonly<Record<string, unknown>>
  readonly csp?: string
  readonly fuses?: Readonly<Record<string, boolean>>
}

/** Run every supplied audit and aggregate the findings. */
export function auditBootPlan(actual: BootPlanActuals): BootAudit {
  const findings: AuditFinding[] = []
  if (actual.fuses !== undefined) findings.push(...auditFuses(actual.fuses).findings)
  if (actual.csp !== undefined) findings.push(...auditCsp(actual.csp).findings)
  if (actual.webPreferences !== undefined) {
    findings.push(...auditWebPreferences(actual.webPreferences).findings)
  }
  if (findings.length === 0) {
    findings.push({
      code: 'boot.nothing-differs',
      severity: 'info',
      detail:
        actual.fuses === undefined && actual.csp === undefined && actual.webPreferences === undefined
          ? 'no actual values were supplied to audit'
          : 'every supplied section matches the hardened plan'
    })
  }
  return { ok: findings.every((finding) => finding.severity !== 'error'), findings }
}
