import { describe, expect, it } from 'vitest'
import { DEFAULT_AGENT_NAME } from '@shared/identity'
import { defaultSystemPrompt } from './index'

/* The backend's shipped prompt is a second place the assistant's identity is
 * written. It must obey the same rule as the runtime prompt: the coworker's
 * own name is the speaker; the product is only the app containing it. */
describe('the backend default system prompt', () => {
  it('names the selected coworker as the speaker', () => {
    const text = defaultSystemPrompt('NEW LANDS')
    expect(text).toContain('You are NEW LANDS')
    expect(text).not.toContain('You are SelfImpulse')
  })

  it('never names the product as the speaker, in any casing', () => {
    for (const name of [undefined, '', '   ', 'SelfImpulse', 'selfimpulse'] as const) {
      const text = defaultSystemPrompt(name)
      expect(text).not.toContain('You are SelfImpulse')
      expect(text).toContain(`You are ${DEFAULT_AGENT_NAME}`)
    }
  })

  it('keeps the owner-chosen name untouched', () => {
    expect(defaultSystemPrompt('Vesta')).toContain('You are Vesta')
    expect(defaultSystemPrompt('  Vesta  ')).toContain('You are Vesta')
  })

  it('still carries the backend working guidance', () => {
    const text = defaultSystemPrompt('NEW LANDS')
    expect(text).toContain('Be concrete and concise')
    expect(text).toContain('verify facts')
  })
})
