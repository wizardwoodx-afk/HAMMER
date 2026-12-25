/**
 * Boundary contract of the ready-made agents marketplace doors. Both channels
 * must be declared, their arguments must be parsed before the body runs, and a
 * rogue frame must be refused before any payload is read.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'

const frameStub = { url: 'file:///app/index.html' }
const windowStub = { webContents: { mainFrame: frameStub, getURL: () => frameStub.url } }

vi.mock('./window', () => ({
  applyTitleBarTheme: vi.fn(),
  getMainWindow: vi.fn(() => windowStub)
}))

const registrations = new Map<string, (...args: unknown[]) => unknown>()

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getAppPath: vi.fn(() => process.cwd()),
    getPath: vi.fn(() => join(tmpdir(), 'selfimpulse-test')),
    setPath: vi.fn(),
    setName: vi.fn()
  },
  ipcMain: {
    handle: vi.fn((channel: string, listener: (...args: unknown[]) => unknown) => {
      registrations.set(channel, listener)
      return undefined as never
    })
  }
}))

import { IPC } from '@shared/ipc'
import { installIpcBoundary, declaredIpcChannels } from './ipcBoundary'
import { handleValidated } from './ipcValidate'
import { MarketplaceAgentInstallArgs, MarketplaceAgentListArgs } from './services/agentMarketplace'

const trusted = { senderFrame: frameStub }
const untrusted = { senderFrame: { url: 'file:///elsewhere/index.html' } }

installIpcBoundary()

describe('ready-made agents marketplace IPC boundary', () => {
  it('declares both channels in the shared catalog', () => {
    expect(declaredIpcChannels().has(IPC.marketplaceAgentsList)).toBe(true)
    expect(declaredIpcChannels().has(IPC.marketplaceAgentsInstall)).toBe(true)
  })

  it('accepts no payload on the list door and refuses anything else', () => {
    const body = vi.fn(async () => [])
    handleValidated(IPC.marketplaceAgentsList, MarketplaceAgentListArgs, body)
    const listener = registrations.get(IPC.marketplaceAgentsList)!

    for (const bad of [null, {}, [], 'ceo', 0]) {
      expect(() => listener(trusted as never, bad)).toThrow(/Invalid marketplace:agents:list input/)
    }
    expect(body, 'no invalid payload reached the handler').not.toHaveBeenCalled()

    expect(listener(trusted as never, undefined)).toBeInstanceOf(Promise)
    expect(body).toHaveBeenCalledTimes(1)
  })

  it('accepts exactly one bounded id on the install door', () => {
    const body = vi.fn(async (_event: unknown, _id: string) => ({ agentId: 'agent_1' }))
    handleValidated(IPC.marketplaceAgentsInstall, MarketplaceAgentInstallArgs, body)
    const listener = registrations.get(IPC.marketplaceAgentsInstall)!

    for (const bad of [undefined, null, '', '   ', 42, { id: 'ceo' }, 'x'.repeat(121)]) {
      expect(() => listener(trusted as never, bad)).toThrow(
        /Invalid marketplace:agents:install input/
      )
    }
    expect(body).not.toHaveBeenCalled()

    void listener(trusted as never, '  ceo  ')
    expect(body).toHaveBeenCalledWith(trusted, 'ceo')
  })

  it('refuses a rogue frame before the body or the payload parser runs', () => {
    const body = vi.fn(async () => [])
    handleValidated(IPC.marketplaceAgentsList, MarketplaceAgentListArgs, body)
    const listener = registrations.get(IPC.marketplaceAgentsList)!
    expect(() => listener(untrusted as never, undefined)).toThrow(/Untrusted IPC sender/)
    expect(body).not.toHaveBeenCalled()
  })

  it('wires the same channels in main and preload', () => {
    const main = readFileSync(join(process.cwd(), 'src/main/ipc.ts'), 'utf8')
    expect(main).toContain('handleValidated(IPC.marketplaceAgentsList, MarketplaceAgentListArgs')
    expect(main).toContain('handleValidated(IPC.marketplaceAgentsInstall, MarketplaceAgentInstallArgs')

    const preload = readFileSync(join(process.cwd(), 'src/preload/index.ts'), 'utf8')
    expect(preload).toContain('ipcRenderer.invoke(IPC.marketplaceAgentsList)')
    expect(preload).toContain('ipcRenderer.invoke(IPC.marketplaceAgentsInstall, id)')
  })
})
