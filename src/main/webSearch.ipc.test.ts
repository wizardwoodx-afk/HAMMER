/**
 * The webSearch IPC handler, driven through the real `registerIpc()` path so
 * the validated door and the trusted-frame boundary are part of the test.
 *
 * The router is mocked on purpose: these tests prove the two things a customer
 * laptop depends on, independent of any live network:
 *   1. whatever carrier + note the router reports is passed through untouched;
 *   2. a total router failure becomes the SAME shape with empty results, carrier
 *      'none' and a plain note — never a thrown raw error to the renderer. The
 *      real error is logged main-side only.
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

const mocks = vi.hoisted(() => ({ search: vi.fn(), route: vi.fn() }))

vi.mock('./services/stealthBrowser/stealthSearchRouter', () => ({
  stealthSearchRouter: {
    search: (...args: unknown[]) => mocks.search(...args),
    route: () => mocks.route()
  },
  StealthSearchRouter: class {}
}))

import { ipcMain } from 'electron'
import { IPC } from '@shared/ipc'
import type { WebSearchOutcome } from '@shared/types'
import { registerIpc } from './ipc'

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

beforeAll(() => {
  vi.mocked(ipcMain.handle).mockImplementation(((channel: string, listener: Handler) => {
    handlers.set(channel, listener)
  }) as typeof ipcMain.handle)
  registerIpc()
})

beforeEach(() => {
  mocks.search.mockReset()
  mocks.route.mockReset()
  rows.clear()
})

const invoke = (input: unknown): Promise<WebSearchOutcome> =>
  handlers.get(IPC.webSearch)!(trusted, input) as Promise<WebSearchOutcome>

describe('webSearch IPC handler', () => {
  it('passes the router carrier + note through with its results', async () => {
    const outcome = {
      query: 'cats',
      results: [
        {
          title: 'Cats',
          url: 'https://example.com/cats',
          snippet: 'All about cats',
          engine: 'DuckDuckGo',
          verifiedSource: true
        }
      ],
      sourceEngine: 'DuckDuckGo (plain guarded request)',
      durationMs: 9,
      stealthEvaded: false
    }
    const note = 'Ran as a plain guarded request, not in a browser.'
    mocks.search.mockResolvedValue(outcome)
    mocks.route.mockReturnValue({ carrier: 'plain-request', note })

    const result = await invoke({ query: 'cats', limit: 3 })

    expect(mocks.search).toHaveBeenCalledWith('cats', 3)
    expect(result).toEqual({ ...outcome, carrier: 'plain-request', note })
  })

  it('reports search-browser honestly when the router used it', async () => {
    const outcome = {
      query: 'privacy tools',
      results: [
        {
          title: 'A browser result',
          url: 'https://example.org/result',
          snippet: 'Read in the anonymous browser',
          engine: 'Search browser',
          verifiedSource: true
        }
      ],
      sourceEngine: 'Search browser (Search browser, DuckDuckGo)',
      durationMs: 42,
      stealthEvaded: true
    }
    const note = 'Ran in the anonymous search browser on its own profile.'
    mocks.search.mockResolvedValue(outcome)
    mocks.route.mockReturnValue({ carrier: 'search-browser', note })

    const result = await invoke({ query: 'privacy tools' })

    expect(mocks.search).toHaveBeenCalledWith('privacy tools', undefined)
    expect(result.carrier).toBe('search-browser')
    expect(result.note).toBe(note)
    expect(result.results).toEqual(outcome.results)
    expect(result.stealthEvaded).toBe(true)
  })

  it('returns an empty same-shape result with carrier none when every carrier fails', async () => {
    const realError = new Error('DNS offline')
    mocks.search.mockRejectedValue(realError)
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    try {
      const result = await invoke({ query: 'cats' })

      expect(result).toMatchObject({
        query: 'cats',
        results: [],
        sourceEngine: 'unavailable',
        carrier: 'none',
        durationMs: 0,
        stealthEvaded: false
      })
      expect(result.note.length).toBeGreaterThan(0)
      // The real cause is logged main-side, never leaked into the renderer note.
      expect(result.note).not.toContain('DNS offline')
      expect(errorSpy).toHaveBeenCalledWith('[webSearch] every carrier failed:', realError)
    } finally {
      errorSpy.mockRestore()
    }
  })

  it('refuses invalid input at the boundary before the router runs', async () => {
    expect(() => invoke({ query: '' })).toThrow(/Invalid web:search input/)
    expect(() => invoke({ query: 'ok', limit: 21 })).toThrow(/Invalid web:search input/)
    expect(mocks.search).not.toHaveBeenCalled()
  })
})
