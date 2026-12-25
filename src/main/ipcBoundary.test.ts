/**
 * The IPC boundary is only real if a registration can be refused. These tests
 * drive the actual registrant installed by `registerIpc()`, so a channel that is
 * undeclared, or a frame that is not the app's own, fails at the door rather than
 * somewhere inside a handler that remembered to check.
 */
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

import { ipcMain } from 'electron'
import { IPC } from '@shared/ipc'
import { AUDIT_IPC } from '@shared/audit'
import { GOVERNANCE_IPC } from '@shared/governance'
import { NOMOS_IPC } from '@shared/enterprise'
import { RSIRALS_IPC } from '@shared/rsirals'
import { declaredIpcChannels, installIpcBoundary, ipcBoundaryInstalled } from './ipcBoundary'

const trusted = { senderFrame: frameStub }
const untrusted = { senderFrame: { url: 'file:///elsewhere/index.html' } }

/** Registers through whatever `ipcMain.handle` is right now, as production does. */
const register = (channel: string, listener: (...args: unknown[]) => unknown): void => {
  ipcMain.handle(channel as never, listener as never)
}

describe('the IPC boundary', () => {
  it('takes over the registrant exactly once', () => {
    installIpcBoundary()
    expect(ipcBoundaryInstalled()).toBe(true)
    // A second install must not wrap the wrapper and double-assert the frame.
    installIpcBoundary()
    const called = vi.fn()
    register(IPC.mcpList, called)
    registrations.get(IPC.mcpList)!(trusted)
    expect(called).toHaveBeenCalledTimes(1)
  })

  it('declares a surface wide enough to be the union of the real catalogs', () => {
    const declared = declaredIpcChannels()
    expect(declared.size).toBeGreaterThan(200)
    // The blind spot this replaces: an allowlist built from `IPC` alone looked
    // strict while ignoring eight other groups.
    for (const channel of [
      IPC.taskRevert,
      AUDIT_IPC.summary,
      Object.values(NOMOS_IPC)[0],
      Object.values(GOVERNANCE_IPC)[0],
      Object.values(RSIRALS_IPC)[0]
    ]) {
      expect(declared.has(channel as string), `${String(channel)} is declared`).toBe(true)
    }
  })

  it('refuses a channel that no catalog declares', () => {
    expect(() => register('not:declared', () => undefined)).toThrow(/is not declared/)
    expect(registrations.has('not:declared')).toBe(false)
  })

  it('refuses a rogue frame before the handler sees its payload', () => {
    const body = vi.fn(() => 'ran')
    register(IPC.mcpList, body)

    const listener = registrations.get(IPC.mcpList)!
    expect(() => listener(untrusted, 'anything')).toThrow(/Untrusted IPC sender/)
    expect(body, 'the handler body never ran').not.toHaveBeenCalled()

    expect(listener(trusted, 'ignored')).toBe('ran')
  })

  it('passes every positional argument through untouched', () => {
    const received: unknown[] = []
    register(IPC.terminalResize, (_event, ...args) => {
      received.push(...args)
      return undefined
    })
    registrations.get(IPC.terminalResize)!(trusted, 'session-1', 120, 40)
    expect(received).toEqual(['session-1', 120, 40])
  })

  it('refuses a malformed argument before the body runs, on a schemaed channel', () => {
    const received: unknown[] = []
    // Positional, the way every real registrant on this channel is written.
    register(
      IPC.terminalResize,
      (_event: unknown, sessionId: unknown, cols: unknown, rows: unknown) => {
        received.push(sessionId, cols, rows)
        return 'ran'
      }
    )
    const listener = registrations.get(IPC.terminalResize)!

    // cols is bounded and an integer; a renderer sending a string or 1e9 is refused.
    expect(() => listener(trusted, 'session-1', 'not-a-number', 40)).toThrow(/argument 2/)
    expect(() => listener(trusted, 'session-1', 1_000_000, 40)).toThrow(/argument 2/)
    expect(received, 'the handler body never ran').toEqual([])

    expect(listener(trusted, 'session-1', 80, 24)).toBe('ran')
  })

  it('refuses to register an argument-taking channel that nobody declared a schema for', () => {
    // `appInfo` is a no-argument door: nothing declares it in ipcArgSchemas.ts,
    // so a handler that suddenly reads an argument is a new, unreviewed surface.
    expect(() => register(IPC.appInfo, (_event, input) => input)).toThrow(
      /no entry in ipcArgSchemas\.ts|not listed as self-validated/
    )
  })
})
