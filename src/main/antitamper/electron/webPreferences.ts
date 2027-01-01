/**
 * SelfImpulse anti-tamper - BrowserWindow webPreferences baseline.
 *
 * Every insecure override that has bitten Electron apps is checked here:
 * node integration, context isolation off, sandbox off, web security off,
 * mixed content allowed, experimental blink features, devtools in a production
 * window, drag-drop navigation. The baseline is the posture `src/main/window.ts`
 * already ships with, expressed as data so it can be re-checked anywhere a
 * window is created - including windows added later by other modules.
 *
 * Two entry points:
 *  - `secureWebPreferences(overrides)` merges overrides onto the hardened
 *    defaults and validates the result; a critical override throws at window
 *    creation time (fail-closed).
 *  - `checkWebPreferences(prefs)` is the advisory report used by audits.
 */

import { SelfImpulseError } from '@shared/contracts'

export const WEB_PREFS_VERSION = 1 as const

export interface WebPreferencesBaseline {
  readonly contextIsolation: boolean
  readonly sandbox: boolean
  readonly nodeIntegration: boolean
  readonly nodeIntegrationInWorker: boolean
  readonly nodeIntegrationInSubFrames: boolean
  readonly webSecurity: boolean
  readonly allowRunningInsecureContent: boolean
  readonly experimentalFeatures: boolean
  readonly webviewTag: boolean
  readonly safeDialogs: boolean
  readonly navigateOnDragDrop: boolean
  readonly javascript: boolean
  readonly devTools: boolean
}

/** Hardened defaults for every window the app creates. */
export function hardenedWebPreferences(): WebPreferencesBaseline {
  return {
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    experimentalFeatures: false,
    webviewTag: false,
    safeDialogs: true,
    navigateOnDragDrop: false,
    javascript: true,
    devTools: false
  }
}

export interface WebPrefsProblem {
  readonly key: keyof WebPreferencesBaseline
  readonly expected: unknown
  readonly actual: unknown
  readonly severity: 'critical' | 'warning'
  readonly detail: string
}

export interface WebPrefsReport {
  readonly ok: boolean
  readonly problems: readonly WebPrefsProblem[]
}

interface Rule {
  readonly key: keyof WebPreferencesBaseline
  readonly expected: unknown
  readonly severity: 'critical' | 'warning'
  readonly detail: string
}

const RULES: readonly Rule[] = [
  { key: 'contextIsolation', expected: true, severity: 'critical', detail: 'contextIsolation=false exposes preload globals to a compromised renderer' },
  { key: 'sandbox', expected: true, severity: 'critical', detail: 'sandbox=false gives the renderer OS-level reach' },
  { key: 'nodeIntegration', expected: false, severity: 'critical', detail: 'nodeIntegration=true hands require() to page JavaScript' },
  { key: 'nodeIntegrationInWorker', expected: false, severity: 'critical', detail: 'Node in workers defeats renderer isolation' },
  { key: 'nodeIntegrationInSubFrames', expected: false, severity: 'critical', detail: 'Node in iframes executes framed code with full reach' },
  { key: 'webSecurity', expected: true, severity: 'critical', detail: 'webSecurity=false disables the same-origin policy and CSP enforcement' },
  { key: 'allowRunningInsecureContent', expected: false, severity: 'critical', detail: 'mixed-content downgrade on an https page' },
  { key: 'javascript', expected: true, severity: 'critical', detail: 'javascript=false breaks the shell and must never be flipped by config' },
  { key: 'experimentalFeatures', expected: false, severity: 'warning', detail: 'experimental blink features expand the attack surface' },
  { key: 'webviewTag', expected: false, severity: 'warning', detail: '<webview> is a second, harder-to-audit browser surface' },
  { key: 'safeDialogs', expected: true, severity: 'warning', detail: 'safeDialogs=false allows script-triggered repeated native dialogs' },
  { key: 'navigateOnDragDrop', expected: false, severity: 'warning', detail: 'dropping a file onto the window must not navigate it' },
  { key: 'devTools', expected: false, severity: 'warning', detail: 'devtools must be closed in production windows' }
]

/**
 * Advisory check. A key that is absent means "Electron default", which is
 * accepted here: the point is to catch explicit insecure overrides, not to
 * force every caller to spell out defaults Electron already gets right.
 */
export function checkWebPreferences(prefs: object): WebPrefsReport {
  const bag = prefs as Readonly<Record<string, unknown>>
  const problems: WebPrefsProblem[] = []
  for (const rule of RULES) {
    const actual = bag[rule.key]
    if (actual === undefined) continue
    if (actual !== rule.expected) {
      problems.push({
        key: rule.key,
        expected: rule.expected,
        actual,
        severity: rule.severity,
        detail: rule.detail
      })
    }
  }
  return { ok: problems.length === 0, problems }
}

/**
 * Fail-closed defaults generator: hardened defaults merged with `overrides`,
 * then validated. Critical problems always throw `CONFINEMENT_DENIED`; pass
 * `tolerateWarnings: false` to make warnings fatal too.
 */
export function secureWebPreferences(
  overrides: Readonly<Record<string, unknown>> = {},
  opts: { tolerateWarnings?: boolean } = {}
): { prefs: WebPreferencesBaseline; report: WebPrefsReport } {
  const merged: Record<string, unknown> = { ...hardenedWebPreferences(), ...overrides }
  const report = checkWebPreferences(merged)
  const criticals = report.problems.filter((problem) => problem.severity === 'critical')
  if (criticals.length > 0) {
    throw new SelfImpulseError('CONFINEMENT_DENIED', 'webPreferences contain critical insecure overrides', {
      details: {
        problems: criticals.map((problem) => ({
          key: problem.key,
          expected: problem.expected,
          actual: problem.actual
        }))
      }
    })
  }
  if (opts.tolerateWarnings === false && report.problems.length > 0) {
    throw new SelfImpulseError('CONFINEMENT_DENIED', 'webPreferences contain flagged overrides (strict mode)', {
      details: { problems: report.problems.map((problem) => ({ key: problem.key, severity: problem.severity })) }
    })
  }
  return { prefs: merged as unknown as WebPreferencesBaseline, report }
}

/** Flagged keys grouped by severity - the audit layer's convenience view. */
export function flaggedWebPreferenceKeys(prefs: object): {
  readonly critical: readonly string[]
  readonly warning: readonly string[]
} {
  const report = checkWebPreferences(prefs)
  return {
    critical: report.problems.filter((problem) => problem.severity === 'critical').map((problem) => problem.key),
    warning: report.problems.filter((problem) => problem.severity === 'warning').map((problem) => problem.key)
  }
}
