/**
 * P4 follow-up: a provider request must be bounded, and only one layer may
 * retry. These tests pin the configuration the runtime scenario depends on.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  MODEL_LIST_TIMEOUT_MS,
  PROVIDER_MAX_RETRIES,
  PROVIDER_REQUEST_TIMEOUT_MS,
  providerClientOptions
} from './limits'

describe('provider request limits', () => {
  it('bounds a request well below the SDK ten-minute default', () => {
    expect(PROVIDER_REQUEST_TIMEOUT_MS).toBeGreaterThanOrEqual(30_000)
    expect(PROVIDER_REQUEST_TIMEOUT_MS).toBeLessThanOrEqual(180_000)
    expect(PROVIDER_REQUEST_TIMEOUT_MS).toBeLessThan(600_000)
  })

  it('leaves retry policy to the bounded turn loop', () => {
    expect(PROVIDER_MAX_RETRIES).toBe(0)
    expect(providerClientOptions()).toEqual({ timeout: PROVIDER_REQUEST_TIMEOUT_MS, maxRetries: 0 })
  })

  it('is applied to both provider clients and to model listing', () => {
    const openai = readFileSync('src/main/agent/providers/openai.ts', 'utf8')
    const anthropic = readFileSync('src/main/agent/providers/anthropic.ts', 'utf8')
    const index = readFileSync('src/main/agent/providers/index.ts', 'utf8')
    for (const source of [openai, anthropic, index]) {
      expect(source).toContain('providerClientOptions()')
    }
    expect(index).toContain('AbortSignal.timeout(MODEL_LIST_TIMEOUT_MS)')
    expect(MODEL_LIST_TIMEOUT_MS).toBeLessThanOrEqual(30_000)
  })
})