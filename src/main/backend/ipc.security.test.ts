import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  backend: {
    emitter: vi.fn(),
    persistSettings: vi.fn(),
    publicSettings: vi.fn(),
    gatewayToken: {
      ensure: vi.fn(() => 'durable-gateway-bearer-canary'),
      fingerprint: vi.fn(() => '0123456789ab')
    }
  }
}))

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: vi.fn(() => 'C:\\mock-profile'), getVersion: vi.fn(() => '0.0.0') },
  safeStorage: {
    isEncryptionAvailable: vi.fn(() => false),
    encryptString: vi.fn(() => Buffer.from('mock-encrypted')),
    decryptString: vi.fn(() => Buffer.from('mock-decrypted'))
  },
  ipcMain: {
    handle: vi.fn((channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, listener)
    })
  },
  dialog: { showMessageBox: vi.fn() },
  clipboard: { writeText: vi.fn() }
}))

vi.mock('./index', () => ({
  getBackend: vi.fn(() => mocks.backend),
  WORK_MODES: {}
}))

vi.mock('./provider', () => ({
  availableProviders: vi.fn(() => []),
  DEFAULT_TIER_CONFIG: {},
  MODEL_TIERS: [],
  tierModel: vi.fn()
}))

vi.mock('./themes', () => ({ styles: vi.fn(() => []) }))
vi.mock('./gateway/channels', () => ({ getAvailableChannels: vi.fn(() => []) }))

const frame = { url: 'file:///app/index.html' }
vi.mock('../window', () => ({
  getMainWindow: vi.fn(() => ({ webContents: { mainFrame: frame, getURL: () => frame.url } }))
}))

import * as backendIpc from './ipc'

const trusted = { senderFrame: frame }
const providerSecret = 'sk-provider-canary-123456789'
const groundedSecret = 'grounded-canary-123456789'
const connectorSecret = 'connector-canary-123456789'
const subscriptionSecret = 'subscription-canary-123456789'
const envSecret = 'env-canary-123456789'

function safeProjection(): Record<string, unknown> {
  return {
    providerId: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: 'sk-p••••7890',
    hasApiKey: true,
    model: 'gpt-test',
    resolvedModel: 'gpt-test',
    systemPrompt: 'Be helpful.',
    temperature: 0.2,
    maxOutputTokens: 4096,
    maxIterations: 12,
    sandbox: true,
    memoryEnabled: true,
    permissions: { read_file: 'allow', run_command: 'ask' },
    workspace: null,
    tier: 'auto',
    tierConfig: {},
    permissionMode: 'manual',
    computerUse: false,
    avatar: 'initial',
    appIcon: 'moon',
    groundedActions: {
      enabled: true,
      baseUrl: 'https://grounded.example',
      apiKey: 'grou••••7890',
      model: 'grounded-model',
      language: 'en',
      temperature: 0,
      maxTokens: 512,
      maxSteps: 12
    },
    mode: 'coding',
    account: {
      name: 'Test',
      email: 'test@example.com',
      role: 'developer',
      planName: 'Free',
      planCredits: 0,
      addOnCredits: 0,
      creditBudget: 0
    },
    providers: []
  }
}

function runtimeSettings(): Record<string, unknown> {
  return {
    ...safeProjection(),
    apiKey: providerSecret,
    groundedActions: { ...(safeProjection().groundedActions as object), apiKey: groundedSecret },
    connectorsApiKey: connectorSecret,
    subscriptionToken: subscriptionSecret,
    extraHeaders: { Authorization: `Bearer ${envSecret}` },
    env: { OPENAI_API_KEY: envSecret }
  }
}

beforeEach(() => {
  mocks.handlers.clear()
  vi.clearAllMocks()
  mocks.backend.persistSettings.mockReturnValue(runtimeSettings())
  mocks.backend.publicSettings.mockReturnValue(safeProjection())
  backendIpc.registerBackendIpc()
})

describe('backend settings IPC response boundary', () => {
  it.each([{}, { tier: 'swift' }, { groundedActions: { enabled: false } }])(
    'returns the public projection rather than runtime secrets for patch %j',
    async (patch) => {
      const response = await mocks.handlers.get(IPC.backendSettingsSave)!(trusted, patch)
      const serialized = JSON.stringify(response)

      expect(response).toEqual(safeProjection())
      for (const secret of [
        providerSecret,
        groundedSecret,
        connectorSecret,
        subscriptionSecret,
        envSecret
      ]) {
        expect(serialized).not.toContain(secret)
      }
    }
  )

  it('drops non-public connector, subscription, header, skill, and env fields', async () => {
    mocks.backend.publicSettings.mockReturnValue({
      ...safeProjection(),
      connectorsApiKey: connectorSecret,
      subscriptionToken: subscriptionSecret,
      extraHeaders: { Authorization: `Bearer ${envSecret}` },
      skills: [{ env: { SECRET: envSecret } }],
      env: { OPENAI_API_KEY: envSecret }
    })

    const response = await mocks.handlers.get(IPC.backendSettingsSave)!(trusted, {})
    expect(response).toEqual(safeProjection())
    expect(JSON.stringify(response)).not.toContain(envSecret)
  })

  it('fails closed if the public projection contains an unmasked provider key', async () => {
    mocks.backend.publicSettings.mockReturnValue({ ...safeProjection(), apiKey: providerSecret })

    // ipcMain.handle converts a synchronous throw into an IPC rejection; mirror that here.
    await expect(
      Promise.resolve().then(() => mocks.handlers.get(IPC.backendSettingsSave)!(trusted, {}))
    ).rejects.toThrow()
  })

  it('exports a strict response schema that rejects raw and extra secret fields', () => {
    const schema = (
      backendIpc as unknown as {
        BackendSettingsPublicResponseSchema?: { parse: (value: unknown) => unknown }
      }
    ).BackendSettingsPublicResponseSchema

    expect(schema).toBeDefined()
    if (!schema) throw new Error('BackendSettingsPublicResponseSchema is not exported')

    expect(schema.parse(safeProjection())).toEqual(safeProjection())
    expect(() => schema.parse({ ...safeProjection(), apiKey: providerSecret })).toThrow()
    expect(() =>
      schema.parse({
        ...safeProjection(),
        groundedActions: {
          ...(safeProjection().groundedActions as object),
          apiKey: groundedSecret
        }
      })
    ).toThrow()
    expect(() => schema.parse({ ...safeProjection(), connectorsApiKey: connectorSecret })).toThrow()
    expect(() => schema.parse({ ...safeProjection(), subscriptionToken: subscriptionSecret })).toThrow()
    expect(() => schema.parse({ ...safeProjection(), env: { OPENAI_API_KEY: envSecret } })).toThrow()
  })

  it('returns only a short gateway fingerprint over IPC', async () => {
    const response = await mocks.handlers.get(IPC.backendGatewayToken)!(trusted)

    expect(response).toBe('0123456789ab')
    expect(response).not.toBe('durable-gateway-bearer-canary')
    expect(mocks.backend.gatewayToken.ensure).not.toHaveBeenCalled()
  })
})
