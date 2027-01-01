import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PROCEED_COUNTDOWN_SECONDS,
  normalizeProceederSettings,
  toProceederSettingsPatch
} from './bridge'

describe('normalizeProceederSettings', () => {
  it('maps the main-side persisted shape onto the form shape', () => {
    const settings = normalizeProceederSettings({
      mode: 'drive',
      plannerRef: 'openai:gpt-5',
      deciderRef: 'local:judge',
      confirmCountdownSeconds: 42,
      keyRefNames: ['OPENAI_API_KEY', 'SECOND_KEY'],
      sttRef: 'openai:whisper-1'
    })
    expect(settings).toMatchObject({
      mode: 'drive',
      plannerRef: 'openai:gpt-5',
      deciderRef: 'local:judge',
      countdownSeconds: 42,
      countdown: 42,
      keyRefName: 'OPENAI_API_KEY',
      keyRefNames: ['OPENAI_API_KEY', 'SECOND_KEY'],
      sttRef: 'openai:whisper-1'
    })
  })

  it('accepts the copied UI shape unchanged', () => {
    const settings = normalizeProceederSettings({
      plannerRef: 'demo:scripted',
      mode: 'guide',
      countdownSeconds: 7,
      countdown: 7,
      keyRefName: 'MY_KEY'
    })
    expect(settings.countdownSeconds).toBe(7)
    expect(settings.keyRefName).toBe('MY_KEY')
    expect(settings.mode).toBe('guide')
  })

  it('falls back to safe defaults for malformed input', () => {
    for (const raw of [null, undefined, 'nope', 42, [], {}]) {
      const settings = normalizeProceederSettings(raw)
      expect(settings.mode).toBe('dry-run')
      expect(settings.plannerRef).toBe('demo:scripted')
      expect(settings.countdownSeconds).toBe(DEFAULT_PROCEED_COUNTDOWN_SECONDS)
      expect(settings.deciderRef).toBeUndefined()
      expect(settings.keyRefName).toBeUndefined()
    }
    expect(normalizeProceederSettings({ mode: 'bogus', countdownSeconds: -1 }).mode).toBe('dry-run')
  })
})

describe('toProceederSettingsPatch', () => {
  it('maps form fields onto the main-side names it actually persists', () => {
    expect(
      toProceederSettingsPatch({
        plannerRef: ' openai:gpt-5 ',
        mode: 'background',
        deciderRef: '',
        countdownSeconds: 12.9,
        keyRefName: 'OPENAI_API_KEY',
        sttRef: ' gemini:live '
      })
    ).toEqual({
      plannerRef: 'openai:gpt-5',
      mode: 'background',
      deciderRef: '',
      confirmCountdownSeconds: 12,
      keyRefNames: ['OPENAI_API_KEY'],
      sttRef: 'gemini:live'
    })
  })

  it('omits fields that are not present so a partial save keeps the rest', () => {
    expect(toProceederSettingsPatch({ countdown: 5 })).toEqual({ confirmCountdownSeconds: 5 })
    expect(toProceederSettingsPatch({})).toEqual({})
    expect(toProceederSettingsPatch({ mode: 'bogus' as never })).toEqual({})
  })

  it('round-trips a full settings record', () => {
    const original = {
      mode: 'drive' as const,
      plannerRef: 'demo:scripted',
      confirmCountdownSeconds: 9,
      keyRefNames: ['A_KEY'],
      sttRef: 'demo:scripted'
    }
    const patched = toProceederSettingsPatch(normalizeProceederSettings(original))
    expect(patched).toEqual({
      mode: 'drive',
      plannerRef: 'demo:scripted',
      confirmCountdownSeconds: 9,
      keyRefNames: ['A_KEY'],
      sttRef: 'demo:scripted'
    })
  })
})
