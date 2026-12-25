/**
 * Backbone model layer: the shared preset registration, the store defaults
 * that make it the model layer for BOTH modes (Self and Cowork share one
 * settings default), the env-keyed backend registry entry, and the mapping of
 * the reasoner endpoint's `reasoning_content` onto the app's thinking surface.
 * Keys are BYOK: nothing here stores a key in code, and the sealed secret is
 * the only form that reaches disk.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const mocks = vi.hoisted(() => {
  const paths = { root: '', tasks: '', workspaces: '', settingsFile: '', schedulesFile: '' }
  const safeStorage = {
    isEncryptionAvailable: vi.fn(() => true),
    encryptString: vi.fn((value: string) => Buffer.from(`sealed:${value}`, 'utf8')),
    decryptString: vi.fn((buffer: Buffer) => buffer.toString('utf8').replace(/^sealed:/, ''))
  }
  return { paths, safeStorage }
})

vi.mock('electron', () => ({ app: { getPath: () => mocks.paths.root }, safeStorage: mocks.safeStorage }))
vi.mock('./paths', () => ({
  getPaths: () => mocks.paths,
  ensureTaskWorkspace: () => mocks.paths.workspaces,
  taskWorkspace: () => mocks.paths.workspaces
}))

// The openai SDK is mocked so streamOpenAI can be fed deepseek-reasoner chunks
// without touching the network.
const sdkChunks: Array<Record<string, unknown>> = []
vi.mock('openai', () => ({
  default: class FakeOpenAI {
    chat = {
      completions: {
        create: async () => ({
          async *[Symbol.asyncIterator]() {
            for (const chunk of sdkChunks) yield chunk
          }
        })
      }
    }
  }
}))

import {
  BACKBONE,
  DEEPSEEK_CONTEXT_WINDOW_TOKENS,
  PROVIDER_PRESETS
} from '@shared/providerPresets'
import { Store } from './store'
import { BUILTIN_PROVIDERS, resolveConfig } from './backend/provider'
import { streamOpenAI } from './agent/providers/openai'
import type { CompletionRequest } from './agent/types'

async function freshStore(): Promise<Store> {
  const root = await fs.mkdtemp(join(tmpdir(), 'selfimpulse-deepseek-'))
  mocks.paths.root = root
  mocks.paths.tasks = join(root, 'tasks')
  mocks.paths.workspaces = join(root, 'workspaces')
  mocks.paths.settingsFile = join(root, 'settings.json')
  mocks.paths.schedulesFile = join(root, 'schedules.json')
  const store = new Store()
  await store.init()
  return store
}

describe('backbone provider preset registration', () => {
  it('is a first-class OpenAI-compatible preset with chat and reasoner models', () => {
    const preset = PROVIDER_PRESETS.find((p) => p.id === 'deepseek')
    expect(preset).toBeDefined()
    expect(preset?.kind).toBe('compatible')
    expect(preset?.baseUrl).toBe('https://api.deepseek.com/v1')
    expect(preset?.models).toEqual(['deepseek-chat', 'deepseek-reasoner'])
    expect(preset?.name).toBe('DeepSeek')
  })

  it('carries the 164K context-window metadata the model badges read', () => {
    const preset = PROVIDER_PRESETS.find((p) => p.id === 'deepseek')
    expect(preset?.modelContextWindows?.['deepseek-chat']).toBe(DEEPSEEK_CONTEXT_WINDOW_TOKENS)
    expect(preset?.modelContextWindows?.['deepseek-reasoner']).toBe(DEEPSEEK_CONTEXT_WINDOW_TOKENS)
    expect(DEEPSEEK_CONTEXT_WINDOW_TOKENS).toBe(163_840)
  })

  it('names the backbone without embedding any key', () => {
    expect(BACKBONE.providerId).toBe('deepseek')
    expect(BACKBONE.baseUrl).toBe('https://api.deepseek.com/v1')
    expect(BACKBONE.defaultModel).toBe('deepseek-chat')
    const serialized = JSON.stringify(PROVIDER_PRESETS)
    expect(serialized).not.toMatch(/sk-[A-Za-z0-9]/)
  })
})

describe('Backbone defaults for both modes', () => {
  it('seeds a fresh profile on the backbone provider with no key stored', async () => {
    const store = await freshStore()
    const settings = store.getPublicSettings()
    expect(settings.defaultProviderId).toBe('deepseek')
    expect(settings.defaultModel).toBe('deepseek-chat')
    const deepseek = settings.providers.find((p) => p.id === 'deepseek')
    expect(deepseek).toMatchObject({
      kind: 'compatible',
      baseUrl: 'https://api.deepseek.com/v1',
      enabled: true,
      hasKey: false
    })
    expect(deepseek?.models).toEqual(['deepseek-chat', 'deepseek-reasoner'])
  })

  it('keeps the default when the user saves an unrelated patch', async () => {
    const store = await freshStore()
    const settings = await store.saveSettings({ agentName: 'Imp' })
    expect(settings.defaultProviderId).toBe('deepseek')
    expect(settings.defaultModel).toBe('deepseek-chat')
  })

  it('drops the backbone default if the provider is removed', async () => {
    const store = await freshStore()
    const settings = await store.saveSettings({ providers: [] })
    expect(settings.defaultProviderId).toBeUndefined()
    expect(settings.defaultModel).toBeUndefined()
  })

  it('does not force a stale default onto profiles written before the backbone', async () => {
    const root = await fs.mkdtemp(join(tmpdir(), 'selfimpulse-deepseek-old-'))
    mocks.paths.root = root
    mocks.paths.tasks = join(root, 'tasks')
    mocks.paths.workspaces = join(root, 'workspaces')
    mocks.paths.settingsFile = join(root, 'settings.json')
    mocks.paths.schedulesFile = join(root, 'schedules.json')
    await fs.writeFile(
      mocks.paths.settingsFile,
      JSON.stringify({
        providers: [{ id: 'p1', name: 'Mine', kind: 'openai', models: ['gpt-x'], enabled: true }]
      }),
      'utf8'
    )
    const store = new Store()
    await store.init()
    const settings = store.getPublicSettings()
    // The seed provider is absent, so the merged-in default is cleared rather
    // than pointing at a provider that does not exist on this profile.
    expect(settings.defaultProviderId).toBeUndefined()
    expect(settings.providers.map((p) => p.id)).toEqual(['p1'])
  })

  it('seals the BYOK key and never writes it in plaintext', async () => {
    const store = await freshStore()
    await store.saveSettings({
      providers: [
        {
          id: 'deepseek',
          name: 'DeepSeek',
          kind: 'compatible',
          baseUrl: 'https://api.deepseek.com/v1',
          models: ['deepseek-chat', 'deepseek-reasoner'],
          enabled: true,
          apiKey: 'sk-byok-test'
        }
      ]
    })
    const raw = JSON.parse(await fs.readFile(mocks.paths.settingsFile, 'utf8')) as {
      providers: Array<{ secret?: string }>
    }
    expect(raw.providers[0].secret?.startsWith('enc:')).toBe(true)
    expect(raw.providers[0].secret).not.toContain('sk-byok-test')
    expect(store.getProviderSecret('deepseek')).toBe('sk-byok-test')
  })
})

describe('env-keyed backend registry', () => {
  const ENV = 'DEEPSEEK_API_KEY'
  const original = process.env[ENV]
  afterEach(() => {
    if (original === undefined) delete process.env[ENV]
    else process.env[ENV] = original
  })

  it('registers the backbone provider with its OpenAI-compatible base URL and default model', () => {
    const entry = BUILTIN_PROVIDERS.find((p) => p.id === 'deepseek')
    expect(entry?.baseUrl).toBe('https://api.deepseek.com/v1')
    expect(entry?.apiKeyEnv).toContain(ENV)
    expect(entry?.defaultModel).toBe('deepseek-chat')
  })

  it('resolves to the backbone provider when the BYOK env key is present', () => {
    process.env[ENV] = 'sk-env-test'
    const cfg = resolveConfig({ providerId: 'deepseek' })
    expect(cfg).toMatchObject({
      providerId: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat'
    })
  })
})

describe('reasoner reasoning content maps to the thinking surface', () => {
  beforeEach(() => {
    sdkChunks.length = 0
  })

  it('streams reasoning_content deltas through onThinking and the result', async () => {
    sdkChunks.push(
      { choices: [{ delta: { reasoning_content: 'step one' } }] },
      { choices: [{ delta: { reasoning_content: ', step two' } }] },
      { choices: [{ delta: { content: 'answer' } }] },
      { choices: [{ delta: {}, finish_reason: 'stop' }] }
    )
    const thinkingDeltas: string[] = []
    const textDeltas: string[] = []
    const request: CompletionRequest = {
      kind: 'compatible',
      apiKey: 'sk-byok-test',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-reasoner',
      system: 'sys',
      messages: [],
      tools: [],
      signal: new AbortController().signal,
      onText: (delta) => textDeltas.push(delta),
      onThinking: (delta) => thinkingDeltas.push(delta)
    }
    const result = await streamOpenAI(request)
    expect(result.thinking).toBe('step one, step two')
    expect(thinkingDeltas).toEqual(['step one', ', step two'])
    expect(result.text).toBe('answer')
    expect(textDeltas).toEqual(['answer'])
  })

  it('leaves plain chat turns untouched when onThinking is absent', async () => {
    sdkChunks.push(
      { choices: [{ delta: { content: 'hello' } }] },
      { choices: [{ delta: {}, finish_reason: 'stop' }] }
    )
    const request: CompletionRequest = {
      kind: 'compatible',
      apiKey: 'sk-byok-test',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      system: 'sys',
      messages: [],
      tools: [],
      signal: new AbortController().signal,
      onText: () => undefined
    }
    const result = await streamOpenAI(request)
    expect(result.text).toBe('hello')
    expect(result.thinking).toBeUndefined()
  })
})
