import { beforeEach, describe, expect, it, vi } from 'vitest'

const { browserServiceMock } = vi.hoisted(() => ({
  browserServiceMock: {
    open: vi.fn(async () => ({})),
    show: vi.fn(),
    evaluate: vi.fn(async () => null),
    dispose: vi.fn()
  }
}))

// The headed tier is the app's in-built browser, not a second window.
vi.mock('../../browser', () => ({ browserService: browserServiceMock }))

import { EmbeddedBrowserHost, PROCEEDER_BROWSER_SCOPE } from './embeddedBrowserHost'

const rawSnapshot = {
  url: 'https://example.com/',
  title: 'Example',
  text: 'Example page text',
  elements: [
    { ref: 'e0', role: 'link', name: 'Docs', selector: '#docs' },
    { ref: 'e1', role: 'button', name: 'Save', selector: 'button.save' }
  ]
}

beforeEach(() => {
  vi.clearAllMocks()
  browserServiceMock.evaluate.mockResolvedValue(rawSnapshot)
})

describe('EmbeddedBrowserHost (in-built browser pane)', () => {
  it('opens, shows and snapshots in the dedicated Proceeder scope', async () => {
    const host = new EmbeddedBrowserHost()
    const snapshot = await host.open('https://example.com')

    expect(PROCEEDER_BROWSER_SCOPE).toBe('proceeder-headed')
    expect(browserServiceMock.open).toHaveBeenCalledWith('proceeder-headed', 'https://example.com/')
    expect(browserServiceMock.show).toHaveBeenCalledWith('proceeder-headed')
    expect(snapshot).toEqual({
      url: 'https://example.com/',
      title: 'Example',
      text: 'Example page text',
      elements: [
        { ref: 'e0', role: 'link', name: 'Docs' },
        { ref: 'e1', role: 'button', name: 'Save' }
      ]
    })
  })

  it('refuses non-http URLs before touching the browser', async () => {
    const host = new EmbeddedBrowserHost()
    await expect(host.open('javascript:alert(1)')).rejects.toMatchObject({
      code: 'browser/invalid-request'
    })
    expect(browserServiceMock.open).not.toHaveBeenCalled()
  })

  it('acts by the selector remembered from the last snapshot', async () => {
    const host = new EmbeddedBrowserHost()
    await host.open('https://example.com')
    browserServiceMock.evaluate.mockResolvedValueOnce({ ok: true })

    await host.act({ action: 'click', ref: 'e1' })

    const actScript = String(browserServiceMock.evaluate.mock.calls[1]?.[1])
    expect(actScript).toContain('button.save')
    expect(actScript).toContain('click')
    // The post-act snapshot is refreshed.
    expect(browserServiceMock.evaluate).toHaveBeenCalledTimes(3)
  })

  it('reports a failed act instead of pretending it worked', async () => {
    const host = new EmbeddedBrowserHost()
    await host.open('https://example.com')
    browserServiceMock.evaluate.mockResolvedValueOnce({ ok: false, error: 'element gone' })
    await expect(host.act({ action: 'click', ref: 'e0' })).rejects.toThrow(/element gone/)
  })

  it('verifyAuth is fail-closed for empty markers and read errors', async () => {
    const host = new EmbeddedBrowserHost()
    await expect(host.verifyAuth('')).resolves.toBe(false)
    await expect(host.verifyAuth('Example')).resolves.toBe(true)
    browserServiceMock.evaluate.mockRejectedValueOnce(new Error('page closed'))
    await expect(host.verifyAuth('Example')).resolves.toBe(false)
  })

  it('close disposes the dedicated scope', async () => {
    const host = new EmbeddedBrowserHost()
    await host.close()
    expect(browserServiceMock.dispose).toHaveBeenCalledWith('proceeder-headed')
  })
})
