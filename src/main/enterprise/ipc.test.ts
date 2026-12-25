/**
 * The enterprise IPC boundary.
 *
 * Two properties are under test, both about what the main process trusts:
 *
 *   - a repository scan may only be pointed at a folder a human actually
 *     granted (a native-dialog pick or a task folder / workspace), and the
 *     check runs on real paths so a symlink cannot widen it;
 *   - an approval's actor is the main process's own local identity, never the
 *     `by` string the renderer sends (kept only so the preload contract does
 *     not change).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  app: { getPath: vi.fn(() => '') },
  safeStorage: {}
}))

const frameStub = { url: 'file:///app/index.html' }
const windowStub = {
  webContents: { mainFrame: frameStub, getURL: () => frameStub.url }
}
const trusted = { senderFrame: frameStub }
const untrusted = { senderFrame: { url: 'file:///elsewhere/index.html' } }

vi.mock('../window', () => ({
  getMainWindow: vi.fn(() => windowStub)
}))

import { ipcMain } from 'electron'
import { MISSIONS_IPC, NOMOS_IPC } from '@shared/enterprise'
import { IPC } from '@shared/ipc'
import { setMissionsOrchestrator } from '../missions'
import {
  GovernanceGate,
  KillSwitch,
  LOCAL_PRINCIPAL_ID,
  memoryKillSwitchStore,
  setNomosGate
} from '../nomos'
import { noteGrantedFolder, registerEnterpriseIpc, resolveScanRoot } from './ipc'

type Handler = (event: unknown, ...args: unknown[]) => unknown

const handlers = new Map<string, Handler>()

let base = ''
let granted = ''
let outside = ''

beforeAll(async () => {
  base = await fs.mkdtemp(join(tmpdir(), 'si-enterprise-ipc-'))
  granted = join(base, 'granted')
  outside = join(base, 'outside')
  await fs.mkdir(join(granted, 'repo', 'src'), { recursive: true })
  await fs.mkdir(outside, { recursive: true })
  await fs.writeFile(join(outside, 'secret.txt'), 'secret')

  vi.mocked(ipcMain.handle).mockImplementation(((channel: string, listener: Handler) => {
    handlers.set(channel, listener)
  }) as typeof ipcMain.handle)

  registerEnterpriseIpc()
  noteGrantedFolder(granted)
})

afterAll(async () => {
  setMissionsOrchestrator(null)
  setNomosGate(null)
  await fs.rm(base, { recursive: true, force: true })
})

describe('resolveScanRoot', () => {
  it('accepts a folder the user granted', async () => {
    expect(await resolveScanRoot(join(granted, 'repo'))).toBe(
      await fs.realpath(join(granted, 'repo'))
    )
  })

  it('accepts a subfolder of a granted folder', async () => {
    expect(await resolveScanRoot(join(granted, 'repo', 'src'))).toBe(
      await fs.realpath(join(granted, 'repo', 'src'))
    )
  })

  it('rejects a sibling directory that was never granted', async () => {
    await expect(resolveScanRoot(outside)).rejects.toThrow(/limited to folders you chose/)
  })

  it('rejects traversal out of a granted folder', async () => {
    await expect(resolveScanRoot(join(granted, '..', 'outside'))).rejects.toThrow(
      /limited to folders you chose/
    )
  })

  it('rejects a symlink/junction that escapes the granted folder', async () => {
    const link = join(granted, 'escape')
    try {
      await fs.symlink(outside, link, 'junction')
    } catch {
      return // symlinks are not available to this account; nothing to test
    }
    await expect(resolveScanRoot(link)).rejects.toThrow(/limited to folders you chose/)
  })

  it('rejects missing folders and null bytes with a clear error', async () => {
    await expect(resolveScanRoot(join(granted, 'missing'))).rejects.toThrow(/does not exist/)
    await expect(resolveScanRoot(`${granted}\0evil`)).rejects.toThrow(/Choose a folder/)
  })
})

describe('missions:startRepoScan', () => {
  it('refuses an ungranted root before any mission starts', async () => {
    const handler = handlers.get(MISSIONS_IPC.startRepoScan)
    expect(handler).toBeTypeOf('function')
    // The uniform IPC boundary now asserts the trusted main frame first; this
    // test is about path grants, so it supplies a trusted sender as the app does.
    await expect(handler?.(trusted, { root: outside })).rejects.toThrow(/limited to folders you chose/)
  })
})

describe('missions:approve', () => {
  it('records the main-side local identity, ignoring the renderer-supplied by', async () => {
    const approve = vi.fn(async () => null)
    setMissionsOrchestrator({ approve } as never)
    const handler = handlers.get(MISSIONS_IPC.approve)
    expect(handler).toBeTypeOf('function')

    const result = await handler?.(
      trusted,
      { missionId: 'm-1', approve: true, by: 'mallory', note: 'ship it' }
    )

    expect(result).toBeNull()
    expect(approve).toHaveBeenCalledWith('m-1', true, LOCAL_PRINCIPAL_ID, 'ship it')
    expect(approve).toHaveBeenCalledTimes(1)
    expect(LOCAL_PRINCIPAL_ID).toBe('local-user')
  })

  it('treats only a literal true as approval', async () => {
    const approve = vi.fn(async () => null)
    setMissionsOrchestrator({ approve } as never)
    const handler = handlers.get(MISSIONS_IPC.approve)
    await handler?.(trusted, { missionId: 'm-2', approve: 'yes', by: 'mallory' })
    expect(approve).toHaveBeenCalledWith('m-2', false, LOCAL_PRINCIPAL_ID, undefined)
  })

  it('rejects an untrusted IPC sender', () => {
    const handler = handlers.get(MISSIONS_IPC.approve)
    expect(() => handler?.(untrusted, { missionId: 'm-3', approve: true })).toThrow(
      /Untrusted IPC/
    )
  })
})

describe('kill-switch release re-authentication (F-00)', () => {
  function engagedGate(): GovernanceGate {
    const gate = new GovernanceGate({
      kill: new KillSwitch(memoryKillSwitchStore()),
      allowUnprovenKillRelease: true
    })
    gate.engageKill('operator incident', LOCAL_PRINCIPAL_ID)
    setNomosGate(gate)
    return gate
  }

  it('refuses a release with no fresh explicit confirmation', () => {
    const gate = engagedGate()
    const release = handlers.get(NOMOS_IPC.release)
    expect(() => release?.(trusted)).toThrow(/re-authentication/)
    expect(gate.killState().engaged).toBe(true)
  })

  it('mints a single-use authorization on confirmation and consumes it on release', async () => {
    const gate = engagedGate()
    const authorize = handlers.get(IPC.nomosAuthorizeKillRelease)
    expect(authorize).toBeTypeOf('function')

    const receipt = (await authorize?.(trusted)) as { ok: true; at: string }
    expect(receipt.ok).toBe(true)
    expect(typeof receipt.at).toBe('string')
    expect(gate.killState().engaged).toBe(true)

    const release = handlers.get(NOMOS_IPC.release)
    const state = release?.(trusted) as ReturnType<GovernanceGate['killState']>
    expect(state.engaged).toBe(false)
    expect(state.authorizedBy).toBe(LOCAL_PRINCIPAL_ID)
    expect(state.nonce).toMatch(/^[0-9a-f]{32}$/)

    // The authorization is single use: a second release without a new
    // confirmation is refused, so a stale confirmation cannot disarm twice.
    expect(() => release?.(trusted)).toThrow(/re-authentication/)
  })

  it('invalidates a pending authorization when the switch is engaged again', async () => {
    const gate = engagedGate()
    const authorize = handlers.get(IPC.nomosAuthorizeKillRelease)
    await authorize?.(trusted)
    const release = handlers.get(NOMOS_IPC.release)

    handlers.get(NOMOS_IPC.kill)?.(trusted, { reason: 'new incident' })
    expect(() => release?.(trusted)).toThrow(/re-authentication/)
    expect(gate.killState().engaged).toBe(true)
  })

  it('refuses to mint an authorization when the switch is not engaged', async () => {
    setNomosGate(new GovernanceGate({ kill: new KillSwitch(memoryKillSwitchStore()) }))
    const authorize = handlers.get(IPC.nomosAuthorizeKillRelease)
    await expect(authorize?.(trusted)).rejects.toThrow(/not engaged/)
  })
})
