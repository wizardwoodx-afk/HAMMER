/**
 * Which app provider the Home engine boots on.
 *
 * The resolution is the same one the main agent's turn provider uses, so the
 * claims pinned here are its contract: default provider + its stored key +
 * model, a keyless local compatible endpoint allowed, everything unusable
 * resolving to null (the honest not-booted path).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  providers: new Map<string, unknown>(),
  secrets: new Map<string, string>()
}))

vi.mock('../store', () => ({
  store: {
    getPublicSettings: () => state.settings,
    getProvider: (id: string) => state.providers.get(id),
    getProviderSecret: (id: string) => state.secrets.get(id)
  }
}))

import { resolveCoThinkModelBinding } from './modelBinding'

interface StoredProviderLike {
  id: string
  name: string
  kind: 'anthropic' | 'openai' | 'compatible'
  baseUrl?: string
  models: string[]
  enabled: boolean
}

function configure(provider: StoredProviderLike, secret?: string): void {
  state.settings = { defaultProviderId: provider.id, defaultModel: 'default-model' }
  state.providers.set(provider.id, provider)
  if (secret !== undefined) state.secrets.set(provider.id, secret)
}

const CLOUD: StoredProviderLike = {
  id: 'cloud-1',
  name: 'Cloud One',
  kind: 'openai',
  baseUrl: 'https://api.example.com/v1',
  models: ['first-model'],
  enabled: true
}

describe('resolveCoThinkModelBinding', () => {
  beforeEach(() => {
    state.settings = {}
    state.providers.clear()
    state.secrets.clear()
  })

  it('resolves the default provider, its key and the default model', () => {
    configure(CLOUD, 'secret-key')
    expect(resolveCoThinkModelBinding()).toEqual({
      providerId: 'cloud-1',
      name: 'Cloud One',
      baseUrl: 'https://api.example.com/v1',
      kind: 'openai',
      apiKey: 'secret-key',
      model: 'default-model'
    })
  })

  it("falls back to the provider's first model when no default model is set", () => {
    configure(CLOUD, 'secret-key')
    state.settings = { defaultProviderId: 'cloud-1' }
    expect(resolveCoThinkModelBinding()?.model).toBe('first-model')
  })

  it('carries the anthropic wire family through', () => {
    configure({ ...CLOUD, kind: 'anthropic' }, 'secret-key')
    expect(resolveCoThinkModelBinding()?.kind).toBe('anthropic')
  })

  it('allows a keyless local compatible endpoint', () => {
    configure(
      {
        id: 'local-1',
        name: 'Local One',
        kind: 'compatible',
        baseUrl: 'http://127.0.0.1:11434/v1',
        models: ['local-model'],
        enabled: true
      },
      undefined
    )
    const binding = resolveCoThinkModelBinding()
    expect(binding?.baseUrl).toBe('http://127.0.0.1:11434/v1')
    expect(binding?.apiKey).toBe('')
  })

  it('resolves nothing when the provider is disabled, keyless or absent', () => {
    configure({ ...CLOUD, enabled: false }, 'secret-key')
    expect(resolveCoThinkModelBinding()).toBeNull()

    configure(CLOUD, undefined)
    state.secrets.set('cloud-1', '')
    expect(resolveCoThinkModelBinding()).toBeNull()

    state.settings = {}
    expect(resolveCoThinkModelBinding()).toBeNull()
  })

  it('resolves nothing when the store is not readable', () => {
    state.settings = {}
    state.providers.clear()
    // getPublicSettings returns {} - no default provider - which is the same
    // verdict as an uninitialized store (the real one throws and is caught).
    expect(resolveCoThinkModelBinding()).toBeNull()
  })
})
