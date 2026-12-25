import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const mocks = vi.hoisted(() => ({
  createLocalApiServer: vi.fn(),
  atomicWriteFile: vi.fn(),
  getPaths: vi.fn()
}))

vi.mock('./server', () => ({
  createLocalApiServer: mocks.createLocalApiServer
}))

vi.mock('../../atomic', () => ({
  atomicWriteFile: mocks.atomicWriteFile
}))

vi.mock('../../paths', () => ({
  getPaths: mocks.getPaths
}))

vi.mock('../../store', () => ({ store: {} }))
vi.mock('../../agent/runtime', () => ({ agentRuntime: {} }))
vi.mock('../../services/skills', () => ({ skillService: { list: () => [], read: async () => null } }))
vi.mock('../../services/proactiveService', () => ({ proactiveService: {} }))
vi.mock('../../selfimpulse/bridge/facade', () => ({ selfImpulseEngineStatus: () => ({}) }))
vi.mock('../themes', () => ({ styles: () => [] }))
vi.mock('../index', () => ({ getBackend: () => ({ memory: { search: () => [] } }) }))

import { SessionToken } from './sessionToken'
import {
  discoveryFile,
  hardenDiscoveryFile,
  localApiAddress,
  localApiToken,
  startLocalApi,
  stopLocalApi
} from './index'
import type { LocalApiAddress } from '@shared/backendApi'

const address: LocalApiAddress = { url: 'http://127.0.0.1:43210', port: 43210, version: 'v1' }

function fakeServer(start: () => Promise<LocalApiAddress> = async () => address) {
  const token = new SessionToken()
  return {
    token,
    version: 'v1' as const,
    start: vi.fn(start),
    stop: vi.fn(async () => {}),
    address: () => null
  }
}

let root = ''

beforeEach(async () => {
  root = join(tmpdir(), `selfimpulse-api-index-${process.pid}-${Date.now()}`)
  mocks.createLocalApiServer.mockReset()
  mocks.atomicWriteFile.mockReset()
  mocks.atomicWriteFile.mockResolvedValue(undefined)
  mocks.getPaths.mockReset()
  mocks.getPaths.mockReturnValue({ root, logs: join(root, 'logs') })
})

afterEach(async () => {
  await stopLocalApi()
})

describe('startLocalApi state cleanup', () => {
  it('clears partial state when start fails so a retry can succeed', async () => {
    const failing = fakeServer(async () => {
      throw new Error('EADDRINUSE')
    })
    const working = fakeServer()
    mocks.createLocalApiServer.mockReturnValueOnce(failing).mockReturnValueOnce(working)

    await expect(startLocalApi()).rejects.toThrow('EADDRINUSE')
    expect(localApiAddress()).toBeNull()
    expect(localApiToken()).toBeNull()
    expect(failing.stop).toHaveBeenCalledTimes(1)

    await expect(startLocalApi()).resolves.toEqual(address)
    expect(localApiAddress()).toEqual(address)
    expect(localApiToken()).toBe(working.token.value)
  })

  it('stops the server and clears state when writing the discovery file fails', async () => {
    const working = fakeServer()
    mocks.createLocalApiServer.mockReturnValue(working)
    mocks.atomicWriteFile.mockRejectedValueOnce(new Error('disk full'))

    await expect(startLocalApi()).rejects.toThrow('disk full')
    expect(working.stop).toHaveBeenCalledTimes(1)
    expect(localApiAddress()).toBeNull()
    expect(localApiToken()).toBeNull()
  })

  it('removes the discovery file even if stopping the server throws', async () => {
    const working = fakeServer()
    working.stop.mockRejectedValueOnce(new Error('already closing'))
    mocks.createLocalApiServer.mockReturnValue(working)

    await startLocalApi()
    expect(localApiAddress()).toEqual(address)
    mkdirSync(root, { recursive: true })
    const file = discoveryFile()
    writeFileSync(file, '{"token":"secret"}')
    await expect(stopLocalApi()).rejects.toThrow('already closing')
    expect(localApiAddress()).toBeNull()
    expect(localApiToken()).toBeNull()
    expect(existsSync(file)).toBe(false)
  })
})

describe('discovery file ACL hardening', () => {
  it('grants only the current user and strips inheritance on Windows', async () => {
    const run = vi.fn(async (_command: string, _args: string[]) => {})
    const file = 'C:\\data\\backend-api.json'
    await expect(
      hardenDiscoveryFile(file, { platform: 'win32', username: 'alice', run })
    ).resolves.toBe(true)
    const command = run.mock.calls[0]?.[0]
    expect(String(command)).toMatch(/icacls\.exe$/i)
    expect(run.mock.calls[0]?.[1]).toEqual([file, '/inheritance:r', '/grant:r', 'alice:F'])
  })

  it('leaves POSIX permissions to the 0600 mode', async () => {
    const run = vi.fn(async () => {})
    await expect(
      hardenDiscoveryFile('/data/backend-api.json', { platform: 'linux', username: 'alice', run })
    ).resolves.toBe(false)
    expect(run).not.toHaveBeenCalled()
  })

  it('is best effort when icacls fails', async () => {
    const run = vi.fn(async () => {
      throw new Error('Access is denied')
    })
    await expect(
      hardenDiscoveryFile('C:\\data\\backend-api.json', { platform: 'win32', username: 'alice', run })
    ).resolves.toBe(false)
  })
})

// Ensure discoveryFile resolves under the mocked profile root.
it('resolves the discovery file inside the profile root', () => {
  expect(discoveryFile()).toBe(join(root, 'backend-api.json'))
})
