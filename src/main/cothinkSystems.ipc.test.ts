/**
 * Boundary contract of the systems door. The channel must be declared, the
 * strict request union must be parsed before the body runs, and a rogue frame
 * must be refused before any payload is read.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const frameStub = { url: 'file:///app/index.html' }
const windowStub = { webContents: { mainFrame: frameStub, getURL: () => frameStub.url } }

vi.mock('./window', () => ({
  applyTitleBarTheme: vi.fn(),
  getMainWindow: vi.fn(() => windowStub)
}))

const registrations = new Map<string, (...args: unknown[]) => unknown>()

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, listener: (...args: unknown[]) => unknown) => {
      registrations.set(channel, listener)
      return undefined as never
    })
  }
}))

import { COTHINK_IPC, type CothinkSystemsRequest } from '@shared/cothink'
import { installIpcBoundary, declaredIpcChannels } from './ipcBoundary'
import { Schemas, handleValidated } from './ipcValidate'

const trusted = { senderFrame: frameStub }
const untrusted = { senderFrame: { url: 'file:///elsewhere/index.html' } }

const request: CothinkSystemsRequest = { op: 'focus.evaluate', input: {} }

installIpcBoundary()

describe('cothink systems IPC boundary', () => {
  it('declares the channel and routes the strict request through the validator', () => {
    expect(declaredIpcChannels().has(COTHINK_IPC.systems)).toBe(true)

    const body = vi.fn(() => 'ran')
    handleValidated(COTHINK_IPC.systems, Schemas.cothinkSystems, body)
    const listener = registrations.get(COTHINK_IPC.systems)!

    for (const bad of [
      undefined,
      null,
      'focus.evaluate',
      { op: 'focus.teleport', input: {} },
      { op: 'focus.evaluate' },
      { op: 'focus.evaluate', input: { at: 1 } },
      { op: 'focus.evaluate', input: {}, extra: true }
    ]) {
      expect(() => listener(trusted as never, bad)).toThrow(/Invalid cothink:systems input/)
    }
    expect(body, 'no invalid request reached the handler').not.toHaveBeenCalled()

    expect(listener(trusted as never, request)).toBe('ran')
    expect(body).toHaveBeenCalledTimes(1)
    expect(body).toHaveBeenCalledWith(trusted, request)
  })

  it('refuses a rogue frame before the body or the payload parser runs', () => {
    const body = vi.fn(() => 'ran')
    handleValidated(COTHINK_IPC.systems, Schemas.cothinkSystems, body)
    const listener = registrations.get(COTHINK_IPC.systems)!
    expect(() => listener(untrusted as never, request)).toThrow(/Untrusted IPC sender/)
    expect(body).not.toHaveBeenCalled()
  })

  it('wires the same channel in main and preload', () => {
    const main = readFileSync(join(process.cwd(), 'src/main/ipc.ts'), 'utf8')
    expect(main).toContain('handleValidated(COTHINK_IPC.systems, Schemas.cothinkSystems, async')

    const preload = readFileSync(join(process.cwd(), 'src/preload/index.ts'), 'utf8')
    expect(preload).toContain('ipcRenderer.invoke(COTHINK_IPC.systems, request)')
  })
})
