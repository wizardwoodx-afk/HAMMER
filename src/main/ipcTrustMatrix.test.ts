/**
 * C005 — the per-handler sender-trust matrix, measured rather than assumed.
 *
 * The earlier audit counted `assertTrustedMainFrame` call sites in source and
 * read the 159 registrations without one as unprotected. That is the wrong
 * question: `installIpcBoundary()` replaces `ipcMain.handle` before any
 * registration, so every channel installed by `registerIpc()` — including the
 * ones in `cowork/ipc.ts`, `audit/index.ts`, `enterprise/ipc.ts` and the
 * enterprise stacks — is wrapped with the same frame assertion.
 *
 * These tests drive the real registrars through the real boundary and attack
 * every channel that comes out. What is pinned:
 *
 *   - the surface is the whole catalog, not a hand-written list;
 *   - a frame that is not the app's one main frame is refused on every channel,
 *     before its payload is parsed or any handler body runs;
 *   - a frame with the right identity but the wrong document is refused as an
 *     origin mismatch;
 *   - with a trusted frame, validation still runs (trust does not disable it);
 *   - the privileged doors the ledger names are present in the captured surface.
 *
 * If someone adds a registration that bypasses the boundary — a captured
 * `ipcMain.handle` reference, or a direct `ipcMain.handle` after a re-assign —
 * the channel count and the per-channel refusal both fail.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'

const stubs = vi.hoisted(() => {
  const mainFrame = { url: 'file:///app/index.html' }
  const getURL = vi.fn(() => mainFrame.url)
  const window = { webContents: { mainFrame, getURL } }
  return { mainFrame, window, getURL }
})

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  app: {
    getPath: vi.fn(() => ''),
    getVersion: vi.fn(() => '0.0.0'),
    getName: vi.fn(() => 'SelfImpulse'),
    isPackaged: false
  },
  safeStorage: { isEncryptionAvailable: vi.fn(() => false) },
  Notification: { isSupported: vi.fn(() => false) },
  dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() },
  shell: { openPath: vi.fn(), showItemInFolder: vi.fn() },
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcRenderer: { invoke: vi.fn(), on: vi.fn(), removeListener: vi.fn() },
  webUtils: { getPathForFile: vi.fn() }
}))

vi.mock('./window', () => ({
  applyTitleBarTheme: vi.fn(),
  getMainWindow: vi.fn(() => stubs.window)
}))

vi.mock('./audit/runtime', () => ({
  runtimeAudit: {
    record: vi.fn(async () => undefined),
    status: vi.fn(async () => ({ ok: true, entries: 0, head: null })),
    entries: vi.fn(async () => []),
    events: vi.fn(async () => []),
    flush: vi.fn(async () => undefined)
  }
}))

vi.mock('./coworkControl/runtime', () => ({
  requireLocalEnterprise: vi.fn(async () => undefined),
  authorizeMissionTeam: vi.fn(async () => []),
  authorizeNativeTaskTool: vi.fn(async () => ({ allowed: true })),
  enterpriseControl: vi.fn()
}))

import { ipcMain } from 'electron'
import { registerIpc } from './ipc'
import { IPC } from '@shared/ipc'
import { AUDIT_IPC } from '@shared/audit'
import { MISSIONS_IPC, NOMOS_IPC, SPHRAGIS_IPC } from '@shared/enterprise'
import { SELFIMPULSE_ENTERPRISE_IPC } from '@shared/selfimpulseCowork/ipc'
import { COTHINK_API_VERSION, COTHINK_IPC } from '@shared/cothink'

type Handler = (event: unknown, ...args: unknown[]) => unknown

/** Channel → the exact listener a renderer would reach. */
const handlers = new Map<string, Handler>()

/** Channel → the sync (`ipcMain.on`) listeners, e.g. the Home handshake. */
const syncHandlers = new Map<string, (event: unknown) => void>()

beforeAll(() => {
  // Capture what the boundary installs, then install the boundary itself.
  vi.mocked(ipcMain.handle).mockImplementation(((channel: string, listener: Handler) => {
    handlers.set(channel, listener)
    return undefined as never
  }) as typeof ipcMain.handle)
  vi.mocked(ipcMain.on).mockImplementation(((channel: string, listener: (event: unknown) => void) => {
    syncHandlers.set(channel, listener)
    return undefined as never
  }) as typeof ipcMain.on)
  registerIpc()
})

const trusted = { senderFrame: stubs.mainFrame }
const rogue = { senderFrame: { url: 'https://attacker.example/index.html' } }
const noFrame = {}

/** The payload is deliberately hostile: if trust failed to stop the call, the
 *  body or the schema would produce a different error than the one asserted. */
const hostilePayload = [{ polluted: true }, 'x', 1, Symbol('nope')]

function attack(listener: Handler, event: unknown): Error {
  try {
    listener(event, ...hostilePayload)
  } catch (error) {
    return error as Error
  }
  throw new Error('the handler returned instead of refusing the sender')
}

const PRIVILEGED = [
  IPC.coworkCreateCase,
  IPC.coworkStartCase,
  IPC.coworkCancelCase,
  IPC.coworkRecordEvidence,
  IPC.coworkCompile,
  IPC.coworkActivateWorkflow,
  AUDIT_IPC.summary,
  AUDIT_IPC.events,
  AUDIT_IPC.export,
  AUDIT_IPC.verify,
  NOMOS_IPC.kill,
  NOMOS_IPC.release,
  MISSIONS_IPC.approve,
  SPHRAGIS_IPC.verify,
  SELFIMPULSE_ENTERPRISE_IPC.killSwitchEngage,
  SELFIMPULSE_ENTERPRISE_IPC.killSwitchRelease,
  SELFIMPULSE_ENTERPRISE_IPC.missionStart,
  SELFIMPULSE_ENTERPRISE_IPC.approvalResolve
]

describe('the sender-trust matrix', () => {
  it('captured the whole registered surface', () => {
    // Measured 291 on 2026-11-12 by capturing every registration through the
    // real boundary. The boundary is only a boundary if it wraps the whole
    // surface, so this floor fails if a registrar starts bypassing it.
    expect(handlers.size).toBeGreaterThan(280)
  })

  it('refuses a rogue frame on every single channel', () => {
    const accepted: string[] = []
    for (const [channel, listener] of handlers) {
      let error: Error
      try {
        error = attack(listener, rogue)
      } catch (thrown) {
        accepted.push(`${channel} (${(thrown as Error).message})`)
        continue
      }
      expect(
        error.message,
        `${channel} answered a frame that is not the app's main frame`
      ).toMatch(/Untrusted IPC (sender|origin)/)
    }
    expect(accepted, `channels that accepted a rogue frame: ${accepted.join(', ')}`).toEqual([])
  })

  it('refuses a frame that never identified itself', () => {
    const accepted: string[] = []
    for (const [channel, listener] of handlers) {
      try {
        listener(noFrame, ...hostilePayload)
        accepted.push(channel)
      } catch {
        /* refused, as required */
      }
    }
    expect(accepted, `channels that accepted a frame-less call: ${accepted.join(', ')}`).toEqual([])
  })

  it('refuses the right frame from the wrong document as an origin mismatch', () => {
    stubs.getURL.mockReturnValueOnce('file:///app/elsewhere.html')
    expect(() => handlers.get(IPC.appInfo)!(trusted)).toThrow(/Untrusted IPC origin/)
    // Restore for the remaining cases.
    stubs.getURL.mockReturnValue(stubs.mainFrame.url)
  })

  it('still validates the payload once the frame is trusted', () => {
    // Trust does not short-circuit validation: a trusted frame sending a bad
    // argument gets the schema error, not a pass.
    expect(() => handlers.get(IPC.windowControl)!(trusted, 'not-an-action')).toThrow(
      /Invalid .* input/
    )
  })

  it('covers the privileged doors the ledger names', () => {
    const missing = PRIVILEGED.filter((channel) => !handlers.has(channel))
    expect(missing, `privileged channels not in the captured surface: ${missing.join(', ')}`).toEqual(
      []
    )
    for (const channel of PRIVILEGED) {
      expect(attack(handlers.get(channel)!, rogue).message).toMatch(/Untrusted IPC (sender|origin)/)
    }
  })

  it('refuses a rogue frame on the Home sync handshake and answers the trusted one', () => {
    // The handshake is the one `ipcMain.on` registration: it runs before
    // renderer code and must apply the same sender rule as every door.
    const handshake = syncHandlers.get(COTHINK_IPC.appInfo)
    expect(handshake, 'the Home handshake must be registered').toBeTypeOf('function')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      // An untrusted frame is ignored outright: no reply is written back.
      const rogueEvent = { senderFrame: rogue.senderFrame, returnValue: undefined as unknown }
      handshake!(rogueEvent)
      expect(rogueEvent.returnValue).toBeUndefined()
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('untrusted frame'))
      const trustedEvent = { senderFrame: stubs.mainFrame, returnValue: undefined as unknown }
      handshake!(trustedEvent)
      expect((trustedEvent as { returnValue: { apiVersion: number } }).returnValue.apiVersion).toBe(
        COTHINK_API_VERSION
      )
    } finally {
      warn.mockRestore()
    }
  })
})