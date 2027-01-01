import { describe, expect, it } from 'vitest'
import {
  DEFAULT_MODEL_PROFILES,
  contextWindowRatio,
  formatContextWindow
} from '../shared/modelCatalog'
import { normalizeAgentError } from './agent/userErrors'

describe('proprietary model catalog', () => {
  it('provides clean default profiles with bounded context windows', () => {
    expect(DEFAULT_MODEL_PROFILES.length).toBeGreaterThanOrEqual(4)
    expect(formatContextWindow(200_000)).toBe('200K')
    expect(formatContextWindow(1_000_000)).toBe('1M')
    expect(contextWindowRatio(1_000_000)).toBe(100)
    expect(contextWindowRatio(200_000)).toBe(20)
  })
})

describe('user-facing error normalizer', () => {
  it('maps raw provider errors into actionable recovery hints', () => {
    const auth = normalizeAgentError(new Error('401 Unauthorized: invalid API key'))
    expect(auth.code).toBe('auth_invalid')
    expect(auth.retryable).toBe(false)

    const rate = normalizeAgentError('HTTP 429 rate limit exceeded')
    expect(rate.code).toBe('rate_limited')
    expect(rate.retryable).toBe(true)

    const perm = normalizeAgentError('EACCES: permission denied')
    expect(perm.code).toBe('permission_denied')
    expect(perm.retryable).toBe(false)
  })
})
