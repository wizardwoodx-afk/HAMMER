/**
 * Settings write guard: the IPC seam applies the active engine's hidden-setting
 * policy before any settings patch is stored.
 */
import { describe, expect, it } from 'vitest'
import { EngineImmutableError, HiddenSettingError } from './policy'
import { assertSettingsWriteAllowed } from './settingsGuard'

describe('settings write guard', () => {
  it('refuses hidden keys for the active engine', () => {
    expect(() => assertSettingsWriteAllowed('work', { chatColor: '#f00' })).toThrow(HiddenSettingError)
    expect(() => assertSettingsWriteAllowed('work', { voice: 'aria' })).toThrow(HiddenSettingError)
    expect(() => assertSettingsWriteAllowed('work', { spokenReplies: true })).toThrow(
      HiddenSettingError
    )
    expect(() => assertSettingsWriteAllowed('work', { accentHue: 120 })).toThrow(HiddenSettingError)
  })

  it('accepts the same keys on the personal engine', () => {
    expect(() =>
      assertSettingsWriteAllowed('personal', { chatColor: '#f00', voice: 'aria', accentHue: 120 })
    ).not.toThrow()
  })

  it('passes an absent or empty patch', () => {
    expect(() => assertSettingsWriteAllowed('work', undefined)).not.toThrow()
    expect(() => assertSettingsWriteAllowed('work', null)).not.toThrow()
    expect(() => assertSettingsWriteAllowed('work', {})).not.toThrow()
  })

  it('refuses an engine switch smuggled through the settings patch', () => {
    expect(() => assertSettingsWriteAllowed('work', { engineId: 'personal' })).toThrow(
      EngineImmutableError
    )
    expect(() => assertSettingsWriteAllowed('work', { engineId: 'work' })).not.toThrow()
  })
})
