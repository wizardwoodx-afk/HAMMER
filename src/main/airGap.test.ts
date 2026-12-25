import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Air-Gapped Sovereign Mode is an enterprise promise: when it is on, no model
 * call may leave the machine. The bug this pins shut is that the rule existed
 * only in `agent/providers/index.ts`, so every turn that went through
 * `backend/provider.ts` — the path the task loop actually uses — reached a cloud
 * endpoint with the mode nominally enabled.
 *
 * Both call sites now share `assertAirGapAllowed`, so a regression in either
 * shows up here.
 */

const mocks = vi.hoisted(() => ({
  airGappedSovereign: false,
  settingsError: false
}))

vi.mock('./store', () => ({
  store: {
    getPublicSettings: () => {
      if (mocks.settingsError) throw new Error('settings unavailable')
      return { governance: { airGappedSovereign: mocks.airGappedSovereign } }
    }
  }
}))

import { assertAirGapAllowed, isAirGapEnforced } from './airGap'

beforeEach(() => {
  mocks.airGappedSovereign = false
  mocks.settingsError = false
})

afterEach(() => {
  mocks.airGappedSovereign = false
  mocks.settingsError = false
})

describe('air-gap enforcement', () => {
  it('is off by default, so ordinary cloud providers still work', () => {
    expect(isAirGapEnforced()).toBe(false)
    expect(() => assertAirGapAllowed('https://api.anthropic.com', 'anthropic')).not.toThrow()
  })

  it('refuses a cloud endpoint when the mode is on', () => {
    mocks.airGappedSovereign = true
    expect(() => assertAirGapAllowed('https://api.anthropic.com', 'anthropic')).toThrow(
      /Air-Gapped Sovereign Mode is enforced/
    )
  })

  it('refuses the built-in default endpoint, which is expressed as an empty baseUrl', () => {
    mocks.airGappedSovereign = true
    expect(() => assertAirGapAllowed(undefined, 'openai')).toThrow(/built-in default endpoint/)
    expect(() => assertAirGapAllowed('', 'openai')).toThrow(/built-in default endpoint/)
  })

  it('admits every loopback form a local model server uses', () => {
    mocks.airGappedSovereign = true
    for (const url of [
      'http://127.0.0.1:11434/v1',
      'http://localhost:1234/v1',
      'http://localhost/v1',
      'https://[::1]:8000/v1'
    ]) {
      expect(() => assertAirGapAllowed(url, 'openai')).not.toThrow()
    }
  })

  it('refuses a loopback name that only looks local', () => {
    mocks.airGappedSovereign = true
    expect(() => assertAirGapAllowed('http://127.0.0.1.evil.example/v1', 'openai')).toThrow(
      /Air-Gapped Sovereign Mode/
    )
  })

  it('names the blocked provider in the refusal so the user can fix it', () => {
    mocks.airGappedSovereign = true
    expect(() => assertAirGapAllowed('https://generativelanguage.googleapis.com/v1beta/openai', 'openai')).toThrow(
      /blocked provider: openai/
    )
  })

  it('fails closed when settings cannot be read', () => {
    mocks.settingsError = true
    expect(isAirGapEnforced()).toBe(true)
    expect(() => assertAirGapAllowed('https://api.anthropic.com', 'anthropic')).toThrow(
      /Air-Gapped Sovereign Mode is enforced/
    )
    expect(() => assertAirGapAllowed('http://127.0.0.1:11434/v1', 'openai')).not.toThrow()
  })
})