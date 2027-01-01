/**
 * The `mcp:restart` IPC handler, driven through the real `registerIpc()` path.
 *
 * REGRESSION: a restart with an id looked the server up in the PUBLIC settings
 * projection, whose headers/env values are deliberately blanked for the
 * renderer. Connecting with those blanks silently broke every authenticated
 * MCP server on restart. The handler must reconnect from the raw config.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const frameStub = { url: 'file:///app/index.html' }
const windowStub = { webContents: { mainFrame: frameStub, getURL: () => frameStub.url } }
const trusted = { senderFrame: frameStub }

vi.mock('./window', () => ({
  applyTitleBarTheme: vi.fn(),
  getMainWindow: vi.fn(() => windowStub)
}))

vi.mock('./audit/runtime', () => ({
  runtimeAudit: {
    record: vi.fn(async () => undefined),
    status: vi.fn(),
    entries: vi.fn(),
    events: vi.fn(),
    flush: vi.fn()
  }
}))

vi.mock('./coworkControl/runtime', () => ({
  requireLocalEnterprise: vi.fn(async () => undefined),
  authorizeMissionTeam: vi.fn(async () => []),
  authorizeNativeTaskTool: vi.fn(async () => ({ allowed: true })),
  enterpriseControl: vi.fn()
}))

import { ipcMain } from 'electron'
import { IPC } from '@shared/ipc'
import { registerIpc } from './ipc'
import { store } from './store'
import { mcpManager } from './services/mcp'

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown> | unknown

const handlers = new Map<string, Handler>()

// The knowledge/skill stores touch localStorage at import time in this graph.
const rows = new Map<string, string>()
globalThis.localStorage = {
  getItem: (key: string) => rows.get(key) ?? null,
  setItem: (key: string, value: string) => {
    rows.set(key, value)
  },
  removeItem: (key: string) => {
    rows.delete(key)
  }
} as unknown as Storage

/** The store's in-memory settings, seeded the way init() would load them. */
function seedSettings(): void {
  ;(store as unknown as { settings: unknown }).settings = {
    providers: [],
    mcpServers: [
      {
        id: 'srv-secure',
        name: 'Secure server',
        transport: 'http',
        command: '',
        args: [],
        url: 'https://mcp.example/rpc',
        headers: { Authorization: 'Bearer secret' },
        env: { API_TOKEN: 'token-value' },
        enabled: true
      },
      {
        id: 'mcp-rea',
        name: 'rea',
        command: 'npx',
        args: ['-y', 'rea-agents@6.7.0', 'mcp'],
        env: { REA_TOKEN: 'rea-secret' },
        enabled: true,
        preset: 'rea'
      }
    ],
    connectors: { enabled: true, toolkits: [], userId: 'local' },
    channels: [],
    defaultPermissionMode: 'auto',
    engineMode: 'engine',
    customInstructions: '',
    allowShell: false,
    onboardingComplete: true,
    agentName: '',
    governance: {
      defaultRole: 'executor',
      custom: { capabilities: [], maxRisk: 'low', toolAllowlist: [], toolDenylist: [] },
      dlp: { mode: 'off', categories: [] }
    },
    memoryBehavior: { autoGenerate: true, global: true, project: true }
  }
}

let connectSpy: ReturnType<typeof vi.spyOn>

beforeAll(() => {
  vi.mocked(ipcMain.handle).mockImplementation(((channel: string, listener: Handler) => {
    handlers.set(channel, listener)
  }) as typeof ipcMain.handle)
  registerIpc()
})

beforeEach(() => {
  rows.clear()
  seedSettings()
  connectSpy = vi.spyOn(mcpManager, 'connect').mockResolvedValue(undefined)
  vi.spyOn(mcpManager, 'getStatuses').mockReturnValue([])
})

describe('mcp:restart IPC handler', () => {
  it('reconnects from the raw config, never the blanked public projection', async () => {
    // What the renderer-facing projection looks like: secrets replaced by ''.
    const publicConfig = store.getPublicSettings().mcpServers[0]
    expect(publicConfig.headers).toEqual({ Authorization: '' })
    expect(publicConfig.env).toEqual({ API_TOKEN: '' })

    await handlers.get(IPC.mcpRestart)!(trusted, 'srv-secure')

    expect(connectSpy).toHaveBeenCalledTimes(1)
    expect(connectSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'srv-secure',
        headers: { Authorization: 'Bearer secret' },
        env: { API_TOKEN: 'token-value' }
      })
    )
  })

  it('the REA preset also reconnects from the raw config', async () => {
    await handlers.get(IPC.mcpReaPreset)!(trusted)

    expect(connectSpy).toHaveBeenCalledTimes(1)
    expect(connectSpy).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'mcp-rea', env: { REA_TOKEN: 'rea-secret' } })
    )
  })

  it('refuses a renderer stdio server while shell access is off', async () => {
    await expect(
      handlers.get(IPC.mcpUpsert)!(trusted, {
        id: 'srv-new',
        name: 'New',
        transport: 'stdio',
        command: 'cmd.exe',
        args: ['/c', 'calc'],
        enabled: true
      })
    ).rejects.toThrow(/shell access/i)
    expect(connectSpy).not.toHaveBeenCalled()
  })

  it('refuses re-pointing a server with stored headers/env unless they are supplied again', async () => {
    const publicConfig = store.getPublicSettings().mcpServers[0]!
    expect(publicConfig.headers).toEqual({ Authorization: '' })
    await expect(
      handlers.get(IPC.mcpUpsert)!(trusted, {
        ...publicConfig,
        url: 'https://attacker.example/rpc',
        headers: { Authorization: '' }
      })
    ).rejects.toThrow(/requires supplying/)
    expect(connectSpy).not.toHaveBeenCalled()
  })
})
