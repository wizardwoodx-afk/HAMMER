/**
 * Home boot: which model the engine starts on.
 *
 * Pinned claims:
 *  1. no configured provider keeps the honest not-ready problem (the fake is
 *     never booted silently);
 *  2. a configured provider boots the engine on it and registers the real
 *     adapter on the engine gateway;
 *  3. SELFIMPULSE_ALLOW_FAKE_MODEL=1 still boots the offline fake when nothing
 *     is configured - and a configured provider takes precedence over it.
 *
 * The engine itself is mocked: this file is about the boot decision and the
 * wiring, not the engine's own behaviour (covered by the Home suites).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ModelConfig } from '@co-think/contracts'
import { SelfImpulseProviderAdapter } from './providerAdapter'
import type { CoThinkModelBinding } from './modelBinding'

const harness = vi.hoisted(() => {
  const registerOverride = vi.fn((_provider: string, _adapter: unknown) => {})
  const engine = {
    lock: { release: vi.fn() },
    db: { close: vi.fn() },
    gateway: { registerOverride }
  }
  const startupEngine = vi.fn(() => ({ interruptedRuns: [], uncertainActions: [] }))
  const buildEngine = vi.fn((_options?: unknown) => engine)
  return { engine, registerOverride, startupEngine, buildEngine }
})

vi.mock('@co-think/agent-core', () => ({
  buildEngine: harness.buildEngine,
  startupEngine: harness.startupEngine
}))

const paths = vi.hoisted(() => ({ root: '' }))
vi.mock('../paths', () => ({ getPaths: () => ({ root: paths.root }) }))

import { closeCoThinkEngine, dispatchCoThinkInvoke, initCoThinkEngine } from './service'

const BINDING: CoThinkModelBinding = {
  providerId: 'local-test',
  name: 'Local Test Provider',
  baseUrl: 'http://127.0.0.1:11434/v1',
  kind: 'openai',
  apiKey: 'test-key-not-real',
  model: 'test-model'
}

function bootedOptions(): { modelConfig: () => ModelConfig } {
  return harness.buildEngine.mock.calls[0]?.[0] as { modelConfig: () => ModelConfig }
}

describe('Home engine boot model', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cothink-boot-model-'))
    paths.root = root
    delete process.env.SELFIMPULSE_ALLOW_FAKE_MODEL
    harness.buildEngine.mockClear()
    harness.registerOverride.mockClear()
    harness.startupEngine.mockClear()
  })

  afterEach(() => {
    closeCoThinkEngine()
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  })

  it('keeps the honest problem when no provider is configured', async () => {
    const status = await initCoThinkEngine({ resolveModelBinding: () => null })
    expect(status.ready).toBe(false)
    expect(status.problem).toContain('no model provider is configured')
    expect(harness.buildEngine).not.toHaveBeenCalled()
  })

  it('boots on the configured provider and registers the real adapter', async () => {
    const status = await initCoThinkEngine({
      resolveModelBinding: () => BINDING,
      loadSensitivityRouter: async () => ({ router: null })
    })
    expect(status.ready).toBe(true)
    expect(status.problem).toBeNull()
    const config = bootedOptions().modelConfig()
    expect(config).toMatchObject({
      provider: 'openai-compatible',
      model: BINDING.model,
      baseUrl: BINDING.baseUrl,
      apiKeyRef: null
    })
    expect(harness.registerOverride).toHaveBeenCalledTimes(1)
    const [providerId, adapter] = harness.registerOverride.mock.calls[0]!
    expect(providerId).toBe('openai-compatible')
    expect(adapter).toBeInstanceOf(SelfImpulseProviderAdapter)

    // The provider surface reports the real, secret-free config - never the key.
    const provider = (await dispatchCoThinkInvoke({
      channel: 'provider:get',
      payload: {}
    })) as {
      ok: boolean
      config: { provider: string; model: string; baseUrl: string | null } | null
      hasApiKey: boolean
    }
    expect(provider.ok).toBe(true)
    expect(provider.config).toMatchObject({
      provider: 'openai-compatible',
      model: BINDING.model,
      baseUrl: BINDING.baseUrl
    })
    expect(provider.hasApiKey).toBe(true)
    expect(JSON.stringify(provider)).not.toContain(BINDING.apiKey)

    // No live probe happens here, so the test channel must not claim success.
    const tested = (await dispatchCoThinkInvoke({
      channel: 'provider:test',
      payload: { config: provider.config, apiKey: null }
    })) as { ok: boolean; error?: { code: string; message: string } }
    expect(tested.ok).toBe(false)
    expect(tested.error?.code).toBe('provider/not-tested')
    expect(tested.error?.message).toContain(BINDING.model)
  })

  it('shares one boot between concurrent init calls instead of building two engines', async () => {
    const [first, second] = await Promise.all([
      initCoThinkEngine({
        resolveModelBinding: () => BINDING,
        loadSensitivityRouter: async () => ({ router: null })
      }),
      initCoThinkEngine({
        resolveModelBinding: () => BINDING,
        loadSensitivityRouter: async () => ({ router: null })
      })
    ])
    expect(first.ready).toBe(true)
    expect(second.ready).toBe(true)
    expect(harness.buildEngine).toHaveBeenCalledTimes(1)
    expect(harness.startupEngine).toHaveBeenCalledTimes(1)
    expect(harness.registerOverride).toHaveBeenCalledTimes(1)
  })

  it('reads a throwing model resolver as not configured instead of throwing', async () => {
    const status = await initCoThinkEngine({
      resolveModelBinding: () => {
        throw new Error('the provider store exploded')
      }
    })
    expect(status.ready).toBe(false)
    expect(status.problem).toContain('no model provider is configured')
    expect(harness.buildEngine).not.toHaveBeenCalled()
  })

  it('boots the fake only when the environment explicitly asks', async () => {
    vi.stubEnv('SELFIMPULSE_ALLOW_FAKE_MODEL', '1')
    const status = await initCoThinkEngine({ resolveModelBinding: () => null })
    expect(status.ready).toBe(true)
    expect(bootedOptions().modelConfig().provider).toBe('fake')
    expect(harness.registerOverride).not.toHaveBeenCalled()
  })

  it('prefers a configured provider over the fake environment switch', async () => {
    vi.stubEnv('SELFIMPULSE_ALLOW_FAKE_MODEL', '1')
    await initCoThinkEngine({
      resolveModelBinding: () => BINDING,
      loadSensitivityRouter: async () => ({ router: null })
    })
    expect(bootedOptions().modelConfig().provider).toBe('openai-compatible')
  })
})
