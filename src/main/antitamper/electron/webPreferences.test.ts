import { describe, expect, it } from 'vitest'
import { SelfImpulseError } from '@shared/contracts'
import {
  checkWebPreferences,
  flaggedWebPreferenceKeys,
  hardenedWebPreferences,
  secureWebPreferences
} from './webPreferences'

describe('the webPreferences baseline', () => {
  it('is clean by its own check', () => {
    expect(checkWebPreferences(hardenedWebPreferences())).toEqual({ ok: true, problems: [] })
  })

  it('matches the posture the main window ships with', () => {
    const baseline = hardenedWebPreferences()
    expect(baseline.contextIsolation).toBe(true)
    expect(baseline.sandbox).toBe(true)
    expect(baseline.nodeIntegration).toBe(false)
    expect(baseline.webSecurity).toBe(true)
    expect(baseline.webviewTag).toBe(false)
    expect(baseline.safeDialogs).toBe(true)
    expect(baseline.navigateOnDragDrop).toBe(false)
  })

  it('flags critical insecure overrides', () => {
    const report = checkWebPreferences({ nodeIntegration: true, sandbox: false })
    expect(report.ok).toBe(false)
    expect(report.problems.map((problem) => problem.key).sort()).toEqual(['nodeIntegration', 'sandbox'])
    expect(report.problems.every((problem) => problem.severity === 'critical')).toBe(true)
  })

  it('treats devtools as a warning, not a failure', () => {
    const report = checkWebPreferences({ devTools: true })
    expect(report.ok).toBe(false)
    expect(report.problems[0]?.severity).toBe('warning')
  })

  it('accepts absent keys as Electron defaults', () => {
    expect(checkWebPreferences({}).ok).toBe(true)
  })
})

describe('secureWebPreferences', () => {
  it('merges safe overrides and keeps the baseline', () => {
    const { prefs, report } = secureWebPreferences({ spellcheck: true, preload: '/tmp/preload.js' })
    expect(prefs.contextIsolation).toBe(true)
    expect(prefs.sandbox).toBe(true)
    expect((prefs as unknown as Record<string, unknown>)['spellcheck']).toBe(true)
    expect((prefs as unknown as Record<string, unknown>)['preload']).toBe('/tmp/preload.js')
    expect(report.ok).toBe(true)
  })

  it('throws fail-closed on a critical override', () => {
    let thrown: unknown
    try {
      secureWebPreferences({ nodeIntegration: true })
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(SelfImpulseError)
    expect((thrown as SelfImpulseError).code).toBe('CONFINEMENT_DENIED')
  })

  it('can make warnings fatal in strict mode', () => {
    expect(() => secureWebPreferences({ webviewTag: true })).not.toThrow()
    expect(() => secureWebPreferences({ webviewTag: true }, { tolerateWarnings: false })).toThrow(
      SelfImpulseError
    )
  })

  it('groups flagged keys for the audit layer', () => {
    expect(flaggedWebPreferenceKeys({ sandbox: false, devTools: true })).toEqual({
      critical: ['sandbox'],
      warning: ['devTools']
    })
  })
})
