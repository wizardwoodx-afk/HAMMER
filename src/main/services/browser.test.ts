/**
 * The browser service owns the window, the partition and the egress boundary.
 * These tests pin the one invariant that is easy to miss: the profile a window
 * was created with must follow the channel record. A channel decision that
 * changes after a window exists must close that window, not keep running a page
 * in the wrong profile.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const h = vi.hoisted(() => {
  interface FakeSession {
    partition: string
    setUserAgent: () => undefined
    setPermissionRequestHandler: () => undefined
    setPermissionCheckHandler: () => undefined
    cookies: { set: (cookie: unknown) => Promise<void> }
    on: () => undefined
    webRequest: { onBeforeRequest: () => undefined }
    clearStorageData: () => Promise<undefined>
    clearCache: () => Promise<undefined>
    clearAuthCache: () => Promise<undefined>
  }
  interface FakeWebContents {
    session: FakeSession
    on: () => undefined
    once: () => undefined
    removeListener: () => undefined
    loadURL: (url: string) => Promise<void>
    getURL: () => string
    getTitle: () => string
    isLoading: () => boolean
    isDestroyed: () => boolean
    executeJavaScript: () => Promise<undefined>
    setWindowOpenHandler: () => undefined
    sendInputEvent: () => undefined
    capturePage: () => Promise<{ isEmpty: () => boolean; toPNG: () => Buffer }>
  }
  const windows: FakeWindow[] = []
  const sessions = new Map<string, FakeSession>()
  const channel = { value: 'search' as 'search' | 'credentials' }
  const cookieCalls: unknown[] = []

  function fakeSession(partition: string): FakeSession {
    const existing = sessions.get(partition)
    if (existing) return existing
    const created: FakeSession = {
      partition,
      setUserAgent: () => undefined,
      setPermissionRequestHandler: () => undefined,
      setPermissionCheckHandler: () => undefined,
      cookies: {
        set: async (cookie: unknown) => {
          cookieCalls.push(cookie)
        }
      },
      on: () => undefined,
      webRequest: { onBeforeRequest: () => undefined },
      clearStorageData: async () => undefined,
      clearCache: async () => undefined,
      clearAuthCache: async () => undefined
    }
    sessions.set(partition, created)
    return created
  }

  class FakeWindow {
    destroyed = false
    url = ''
    webContents: FakeWebContents
    constructor(options: { webPreferences: { partition: string } }) {
      this.webContents = {
        session: fakeSession(options.webPreferences.partition),
        on: () => undefined,
        once: () => undefined,
        removeListener: () => undefined,
        loadURL: async (url: string) => {
          this.url = url
        },
        getURL: () => this.url,
        getTitle: () => 'test title',
        isLoading: () => false,
        isDestroyed: () => this.destroyed,
        executeJavaScript: async () => undefined,
        setWindowOpenHandler: () => undefined,
        sendInputEvent: () => undefined,
        capturePage: async () => ({ isEmpty: () => true, toPNG: () => Buffer.alloc(0) })
      }
      windows.push(this)
    }
    isDestroyed(): boolean {
      return this.destroyed
    }
    destroy(): void {
      this.destroyed = true
    }
    isMinimized(): boolean {
      return false
    }
    restore(): void {}
    show(): void {}
    focus(): void {}
    on(): void {}
    async loadURL(url: string): Promise<void> {
      this.url = url
      await this.webContents.loadURL(url)
    }
  }

  return { windows, sessions, channel, fakeSession, FakeWindow, cookieCalls }
})

vi.mock('electron', () => ({
  BrowserWindow: h.FakeWindow,
  session: { fromPartition: (partition: string) => h.fakeSession(partition) }
}))

vi.mock('../paths', () => ({
  getPaths: () => ({ root: join(tmpdir(), 'si-browser-service-test') })
}))

vi.mock('../egressGuard', () => ({
  assertPublicHttpTarget: async (url: string) => ({ url, address: '8.8.8.8' }),
  syncBlockedHostReason: () => null
}))

vi.mock('./browserChannels', () => ({
  assignChannel: async () => undefined,
  forgetScope: () => undefined,
  forgetTask: () => undefined,
  recordExistsOnDisk: () => false,
  recordFor: () => ({ channel: h.channel.value })
}))

vi.mock('./stealthBrowser/stealthEngine', () => ({
  stealthEngine: { getStealthInjectionScript: () => '' }
}))

import { browserService } from './browser'

beforeEach(() => {
  h.channel.value = 'search'
  h.windows.length = 0
  h.sessions.clear()
  h.cookieCalls.length = 0
  vi.clearAllMocks()
})

describe('browser channel separation', () => {
  it('reuses the window while the channel is unchanged', async () => {
    await browserService.open('task-same', 'https://one.example')
    await browserService.open('task-same', 'https://two.example')

    expect(h.windows).toHaveLength(1)
    expect(h.windows[0].webContents.session.partition).toContain('-search-')
  })

  it('replaces the window when the channel changes so the partition follows the record', async () => {
    await browserService.open('task-drift', 'https://one.example')
    const first = h.windows[0]
    expect(first.webContents.session.partition).toContain('-search-')

    h.channel.value = 'credentials'
    await browserService.open('task-drift', 'https://two.example')

    expect(first.isDestroyed()).toBe(true)
    expect(h.windows).toHaveLength(2)
    const second = h.windows[1]
    expect(second.isDestroyed()).toBe(false)
    expect(second.webContents.session.partition).toContain('-credentials-')
    expect(second.webContents.session.partition).not.toBe(first.webContents.session.partition)
  })
})

describe('browser sign-in import', () => {
  const entry = {
    domain: '.example.com',
    name: 'sid',
    value: 'secret-value',
    path: '/app',
    secure: true,
    httpOnly: true,
    expiresAt: 1_704_067_200,
    sameSite: 'lax' as const
  }

  it('writes cookies into the logins partition, never the search one', async () => {
    const result = await browserService.importCookies('task-cookies', [entry])
    expect(result).toEqual({ imported: 1, failed: 0 })
    expect([...h.sessions.keys()]).toEqual([expect.stringContaining('-credentials-')])
    expect(h.cookieCalls).toEqual([
      {
        url: 'https://example.com/app',
        name: 'sid',
        value: 'secret-value',
        domain: '.example.com',
        path: '/app',
        secure: true,
        httpOnly: true,
        expirationDate: 1_704_067_200,
        sameSite: 'lax'
      }
    ])
  })

  it('counts a refused cookie instead of failing the whole run', async () => {
    await browserService.importCookies('task-refused', [entry])
    const session = [...h.sessions.values()][0]
    session.cookies.set = async () => {
      throw new Error('refused')
    }
    await expect(browserService.importCookies('task-refused', [entry, entry])).resolves.toEqual({
      imported: 0,
      failed: 2
    })
  })

  it('rejects an invalid scope and an empty run is a no-op', async () => {
    await expect(browserService.importCookies('bad scope!', [entry])).rejects.toThrow(
      'Invalid task browser scope.'
    )
    await expect(browserService.importCookies('task-empty', [])).resolves.toEqual({
      imported: 0,
      failed: 0
    })
  })
})
