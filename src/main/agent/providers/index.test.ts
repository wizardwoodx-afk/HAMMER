/**
 * Provider input binding: a stored API key may only travel to the endpoint it
 * was stored for. The renderer supplies both the provider id and the form's
 * base URL for "test connection", so a mismatch must refuse instead of
 * sending the stored key to a caller-chosen host.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  providers: new Map<string, { id: string; baseUrl?: string }>(),
  secrets: new Map<string, string>()
}))

vi.mock('../../store', () => ({
  store: {
    getProvider: (id: string) => h.providers.get(id),
    getProviderSecret: (id: string) => h.secrets.get(id)
  }
}))

import { bindProviderEndpoint } from './index'

const base = { name: 'P', kind: 'openai' as const, models: [], enabled: true }

beforeEach(() => {
  h.providers.clear()
  h.secrets.clear()
})

describe('bindProviderEndpoint', () => {
  it('leaves an unsaved provider input untouched', () => {
    const input = { ...base, baseUrl: 'https://api.example/v1' }
    expect(bindProviderEndpoint(input)).toEqual(input)
  })

  it('refuses a caller-supplied endpoint when the stored key would be used', () => {
    h.providers.set('p1', { id: 'p1', baseUrl: 'https://saved.example/v1' })
    h.secrets.set('p1', 'sk-stored')
    expect(() =>
      bindProviderEndpoint({ ...base, id: 'p1', baseUrl: 'https://attacker.example/v1' })
    ).toThrow(/does not match the saved provider/)
  })

  it('keeps the stored endpoint, including when the caller sends none', () => {
    h.providers.set('p1', { id: 'p1', baseUrl: 'https://saved.example/v1' })
    expect(bindProviderEndpoint({ ...base, id: 'p1' }).baseUrl).toBe('https://saved.example/v1')
    expect(bindProviderEndpoint({ ...base, id: 'p1', baseUrl: 'https://saved.example/v1' }).baseUrl).toBe(
      'https://saved.example/v1'
    )
  })

  it('allows an explicitly supplied key to probe another endpoint', () => {
    h.providers.set('p1', { id: 'p1', baseUrl: 'https://saved.example/v1' })
    expect(
      bindProviderEndpoint({ ...base, id: 'p1', baseUrl: 'https://other.example/v1', apiKey: 'sk-own' }).baseUrl
    ).toBe('https://other.example/v1')
  })
})
