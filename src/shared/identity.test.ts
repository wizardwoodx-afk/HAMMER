import { describe, expect, it } from 'vitest'
import { APP_NAME, DEFAULT_AGENT_NAME, isProductName, resolveAgentName } from './identity'

describe('resolveAgentName', () => {
  it('falls back to the one default name when nothing is set', () => {
    expect(resolveAgentName()).toBe(DEFAULT_AGENT_NAME)
    expect(resolveAgentName(undefined)).toBe(DEFAULT_AGENT_NAME)
    expect(resolveAgentName('')).toBe(DEFAULT_AGENT_NAME)
    expect(resolveAgentName('   ')).toBe(DEFAULT_AGENT_NAME)
  })

  it('keeps a chosen name and trims only the edges', () => {
    expect(resolveAgentName('Vela')).toBe('Vela')
    expect(resolveAgentName('  Vela  ')).toBe('Vela')
    expect(resolveAgentName('Vela Prime')).toBe('Vela Prime')
  })

  it('keeps a coworker name the owner picked, whatever its casing', () => {
    expect(resolveAgentName('NEW LANDS')).toBe('NEW LANDS')
    expect(resolveAgentName('Scout')).toBe('Scout')
  })
})

describe('the product is never the speaker', () => {
  it('does not default the agent to the product name', () => {
    expect(DEFAULT_AGENT_NAME).not.toBe(APP_NAME)
    expect(DEFAULT_AGENT_NAME.toLowerCase()).not.toBe(APP_NAME.toLowerCase())
  })

  it('resolves the product name like an unset one, in any casing', () => {
    expect(isProductName(APP_NAME)).toBe(true)
    expect(isProductName(`  ${APP_NAME.toLowerCase()}  `)).toBe(true)
    expect(isProductName('NEW LANDS')).toBe(false)
    expect(resolveAgentName(APP_NAME)).toBe(DEFAULT_AGENT_NAME)
    expect(resolveAgentName(APP_NAME.toLowerCase())).toBe(DEFAULT_AGENT_NAME)
  })
})
