/**
 * The session policy is a security boundary, so it gets a boundary test: a
 * renderer permission request that is not on the two-item allowlist must be
 * refused, and a later session must inherit the same refusal instead of
 * starting with Electron's grant-by-default behaviour.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

type PermissionHandler = (
  contents: unknown,
  permission: string,
  callback: (granted: boolean) => void
) => void

const requestHandlers: PermissionHandler[] = []
const checkHandlers: Array<(contents: unknown, permission: string) => boolean> = []
const deviceHandlers: Array<() => boolean> = []
const sessionCreated: Array<(session: unknown) => void> = []
const webContentsCreated: Array<(event: unknown, contents: unknown) => void> = []

function fakeSession() {
  return {
    setPermissionRequestHandler: vi.fn((handler: PermissionHandler) => requestHandlers.push(handler)),
    setPermissionCheckHandler: vi.fn((handler: (contents: unknown, permission: string) => boolean) =>
      checkHandlers.push(handler)
    ),
    setDevicePermissionHandler: vi.fn((handler: () => boolean) => deviceHandlers.push(handler))
  }
}

const defaultSession = fakeSession()

vi.mock('electron', () => ({
  app: {
    on: vi.fn((event: string, callback: (a: unknown, b: unknown) => void) => {
      if (event === 'session-created') sessionCreated.push(callback as (session: unknown) => void)
      if (event === 'web-contents-created') webContentsCreated.push(callback)
    })
  },
  session: { defaultSession }
}))

async function load() {
  vi.resetModules()
  requestHandlers.length = 0
  checkHandlers.length = 0
  deviceHandlers.length = 0
  sessionCreated.length = 0
  webContentsCreated.length = 0
  return import('./sessionPolicy')
}

/** The app's own shell document versus a remote page in the sign-in window. */
const appContents = { getURL: () => 'app://selfimpulse/index.html' }
const remoteContents = { getURL: () => 'https://signin.example.com/authorize' }

function ask(handler: PermissionHandler, permission: string, contents: unknown = appContents): boolean {
  let granted = true
  handler(contents, permission, (answer) => {
    granted = answer
  })
  return granted
}

describe('session policy', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('denies every permission a renderer could use to reach the machine', async () => {
    const { installSessionPolicy } = await load()
    installSessionPolicy()
    const handler = requestHandlers[0]
    for (const permission of [
      'media',
      'camera',
      'microphone',
      'geolocation',
      'notifications',
      'midi',
      'midiSysex',
      'fullscreen',
      'openExternal',
      'usb',
      'serial',
      'hid',
      'bluetooth'
    ]) {
      expect(ask(handler, permission), permission).toBe(false)
    }
  })

  it('grants only the clipboard write the UI uses, and only to the app document', async () => {
    const { installSessionPolicy, allowedPermissions } = await load()
    installSessionPolicy()
    expect(ask(requestHandlers[0], 'clipboard-sanitized-write')).toBe(true)
    expect(ask(requestHandlers[0], 'clipboard-sanitized-write', remoteContents)).toBe(false)
    expect([...allowedPermissions()]).toEqual(['clipboard-sanitized-write'])
  })

  it('denies synchronous permission checks for the same set', async () => {
    const { installSessionPolicy } = await load()
    installSessionPolicy()
    expect(checkHandlers[0](appContents, 'media')).toBe(false)
    expect(checkHandlers[0](appContents, 'geolocation')).toBe(false)
    expect(checkHandlers[0](appContents, 'clipboard-sanitized-write')).toBe(true)
    expect(checkHandlers[0](remoteContents, 'clipboard-sanitized-write')).toBe(false)
  })

  it('refuses USB, HID, serial and Bluetooth devices', async () => {
    const { installSessionPolicy } = await load()
    installSessionPolicy()
    expect(deviceHandlers[0]()).toBe(false)
  })

  it('applies the same policy to sessions created later', async () => {
    const { installSessionPolicy } = await load()
    installSessionPolicy()
    const later = fakeSession()
    sessionCreated[0](later)
    expect(later.setPermissionRequestHandler).toHaveBeenCalledTimes(1)
    expect(later.setPermissionCheckHandler).toHaveBeenCalledTimes(1)
    expect(later.setDevicePermissionHandler).toHaveBeenCalledTimes(1)
  })

  it('refuses webview attachment on every new web contents', async () => {
    const { installSessionPolicy } = await load()
    installSessionPolicy()
    const listeners: Array<(event: { preventDefault: () => void }) => void> = []
    const contents = {
      on: vi.fn((event: string, listener: (e: { preventDefault: () => void }) => void) => {
        if (event === 'will-attach-webview') listeners.push(listener)
      })
    }
    webContentsCreated[0](null, contents)
    const preventDefault = vi.fn()
    listeners[0]({ preventDefault })
    expect(preventDefault).toHaveBeenCalled()
  })
})
