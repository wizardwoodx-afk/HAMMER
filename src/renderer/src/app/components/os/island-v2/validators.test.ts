/**
 * Dynamic Island validator tests.
 *
 * Every shipped preset must pass its own validator (the presets are
 * the reference payloads), and a battery of malformed payloads must
 * fail with the right messages. This is the island's input armor —
 * if a preset fails here, either the preset or the contract is lying.
 */

import { describe, expect, test } from 'vitest'
import {
  OK,
  PAYLOAD_VALIDATORS,
  explainIslandPayload,
  isValidIslandPayload,
  validateIslandPayload
} from './validators'
import { PRESETS, presetFor } from './presets'
import type { ActivityKind } from './types'

describe('every preset passes its own validator', (): void => {
  for (const kind of Object.keys(PRESETS) as ActivityKind[]) {
    test(`${kind} preset validates`, (): void => {
      const result = validateIslandPayload(kind, PRESETS[kind])
      expect(result.errors, result.errors.join('; ')).toEqual([])
      expect(result.valid).toBe(true)
      expect(isValidIslandPayload(kind, PRESETS[kind])).toBe(true)
    })
  }
})

describe('validator coverage', (): void => {
  test('all thirty-two kinds have a validator', (): void => {
    expect(Object.keys(PAYLOAD_VALIDATORS)).toHaveLength(32)
  })
})

describe('malformed payloads fail closed', (): void => {
  test('non-object payloads fail', (): void => {
    expect(validateIslandPayload('call', null).valid).toBe(false)
    expect(validateIslandPayload('call', 'call').valid).toBe(false)
    expect(validateIslandPayload('call', 42).valid).toBe(false)
    expect(validateIslandPayload('call', undefined).valid).toBe(false)
  })

  test('missing required fields report each one', (): void => {
    const errors = explainIslandPayload('call', {})
    expect(errors).toContain('caller must be a non-empty string')
    expect(errors).toContain('service must be a non-empty string')
    expect(errors.length).toBeGreaterThan(3)
  })

  test('empty strings are not acceptable', (): void => {
    const result = validateIslandPayload('audio', { ...presetFor('audio'), track: '   ' })
    expect(result.valid).toBe(false)
    expect(result.errors[0]).toContain('track')
  })

  test('audio position cannot exceed duration', (): void => {
    const bad = { ...presetFor('audio'), positionSeconds: 400, durationSeconds: 214 }
    expect(explainIslandPayload('audio', bad)).toContain('positionSeconds cannot exceed durationSeconds')
  })

  test('timer remaining cannot exceed total', (): void => {
    const bad = { ...presetFor('timer'), remainingSeconds: 9999, totalSeconds: 900 }
    expect(explainIslandPayload('timer', bad)).toContain('remainingSeconds cannot exceed totalSeconds')
  })

  test('fractions must stay within 0..1', (): void => {
    expect(validateIslandPayload('flight', { ...presetFor('flight'), progress: 1.5 }).valid).toBe(false)
    expect(validateIslandPayload('flight', { ...presetFor('flight'), progress: -0.1 }).valid).toBe(false)
    expect(validateIslandPayload('build', { ...presetFor('build'), progress: 2 }).valid).toBe(false)
  })

  test('battery levels clamp-check 0..100', (): void => {
    expect(validateIslandPayload('charging', { ...presetFor('charging'), batteryLevel: 101 }).valid).toBe(false)
    expect(validateIslandPayload('charging', { ...presetFor('charging'), batteryLevel: -1 }).valid).toBe(false)
    expect(validateIslandPayload('airpods', { ...presetFor('airpods'), leftBattery: 120 }).valid).toBe(false)
  })

  test('enum fields reject unknown values', (): void => {
    expect(validateIslandPayload('delivery', { ...presetFor('delivery'), stage: 'teleported' }).valid).toBe(false)
    expect(validateIslandPayload('faceid', { ...presetFor('faceid'), status: 'maybe' }).valid).toBe(false)
    expect(validateIslandPayload('weather', { ...presetFor('weather'), severity: 'apocalypse' }).valid).toBe(false)
    expect(validateIslandPayload('build', { ...presetFor('build'), state: 'exploded' }).valid).toBe(false)
  })

  test('privacy needs at least one sensor live', (): void => {
    const bothOff = { ...presetFor('privacy'), camera: false, microphone: false }
    expect(explainIslandPayload('privacy', bothOff)).toContain(
      'a privacy indicator needs camera or microphone on'
    )
  })

  test('voice memo bars must be 0..1 and capped at 30', (): void => {
    const tooLoud = { ...presetFor('voice-memo'), levels: [0.5, 1.4] }
    expect(validateIslandPayload('voice-memo', tooLoud).valid).toBe(false)
    const tooMany = { ...presetFor('voice-memo'), levels: new Array(35).fill(0.5) }
    expect(explainIslandPayload('voice-memo', tooMany)).toContain('levels cannot exceed 30 bars')
  })

  test('cross-field counts cannot invert', (): void => {
    expect(explainIslandPayload('airdrop', { ...presetFor('airdrop'), transferredBytes: 99_999_999 })).toContain(
      'transferredBytes cannot exceed totalBytes'
    )
    expect(explainIslandPayload('sync', { ...presetFor('sync'), doneFiles: 500 })).toContain(
      'doneFiles cannot exceed totalFiles'
    )
    expect(explainIslandPayload('print', { ...presetFor('print'), pagesDone: 900 })).toContain(
      'pagesDone cannot exceed pages'
    )
    expect(explainIslandPayload('agent-run', { ...presetFor('agent-run'), stepsDone: 99 })).toContain(
      'stepsDone cannot exceed steps'
    )
  })

  test('order stages need at least two entries and a valid index', (): void => {
    expect(validateIslandPayload('order', { ...presetFor('order'), stages: ['only'] }).valid).toBe(false)
    expect(validateIslandPayload('order', { ...presetFor('order'), stageIndex: 9 }).valid).toBe(false)
  })

  test('ride ratings stay within 0..5', (): void => {
    expect(validateIslandPayload('ride', { ...presetFor('ride'), rating: 5.5 }).valid).toBe(false)
    expect(validateIslandPayload('ride', { ...presetFor('ride'), rating: -1 }).valid).toBe(false)
  })

  test('the type guard narrows for the compiler', (): void => {
    const maybe: unknown = presetFor('call')
    if (isValidIslandPayload('call', maybe)) {
      expect(maybe.caller.length).toBeGreaterThan(0)
    } else {
      throw new Error('the reference call payload must narrow')
    }
  })

  test('OK is a shared valid constant', (): void => {
    expect(OK.valid).toBe(true)
    expect(OK.errors).toEqual([])
  })
})
