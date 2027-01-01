import { describe, expect, it } from 'vitest'
import {
  ElectronHiddenBrowser,
  buildActScript,
  snapshotFromRaw,
  type ElectronLoader
} from './headlessElectron'
import { KeylessSearchCascade } from './searchProviders'

interface FakeWindowRecord {
  options: Record<string, unknown>
  loadedUrls: string[]
  scripts: string[]
  destroyed: boolean
}

function fakeElectronLoader(
  record: FakeWindowRecord,
  opts?: { loadError?: Error; raw?: unknown }
): ElectronLoader {
  class FakeBrowserWindow {
    options: Record<string, unknown>
    webContents = {
      executeJavaScript: async (code: string) => {
        record.scripts.push(code)
        // Act scripts answer {ok:true}; snapshot scripts answer the raw page.
        if (code.includes('element not found')) return { ok: true }
        return (
          opts?.raw ?? {
            url: 'https://example.com/proceeder',
            title: 'Proceeder home',
            text: 'Proceeder home. Welcome.',
            elements: [
              { ref: 'e0', role: 'searchbox', name: 'Search', selector: 'body > input' },
              { ref: 'e1', role: 'link', name: 'Docs', selector: 'body > a' }
            ]
          }
        )
      }
    }

    constructor(options: Record<string, unknown>) {
      this.options = options
      record.options = options
    }

    async loadURL(url: string): Promise<void> {
      record.loadedUrls.push(url)
      if (opts?.loadError) throw opts.loadError
    }

    isDestroyed(): boolean {
      return record.destroyed
    }

    destroy(): void {
      record.destroyed = true
    }

    close(): void {
      record.destroyed = true
    }
  }
  return async () => ({ BrowserWindow: FakeBrowserWindow })
}

describe('ElectronHiddenBrowser', () => {
  it('throws typed browser/unavailable when Electron has no BrowserWindow (plain Node)', async () => {
    const browser = new ElectronHiddenBrowser({
      electronLoader: async () => ({})
    })
    await expect(browser.open('https://example.com/')).rejects.toMatchObject({
      code: 'browser/unavailable'
    })
  })

  it('throws typed browser/unavailable when the electron import itself fails', async () => {
    const browser = new ElectronHiddenBrowser({
      electronLoader: async () => {
        throw new Error('Cannot find module electron')
      }
    })
    await expect(browser.open('https://example.com/')).rejects.toMatchObject({
      code: 'browser/unavailable'
    })
  })

  it('default loader in plain Node resolves unavailable, never a launched window', async () => {
    const browser = new ElectronHiddenBrowser()
    await expect(browser.open('https://example.com/')).rejects.toMatchObject({
      code: 'browser/unavailable'
    })
  })

  it('opens hidden+sandboxed with a fake Electron, extracts a snapshot, destroys the window', async () => {
    const record: FakeWindowRecord = { options: {}, loadedUrls: [], scripts: [], destroyed: false }
    const browser = new ElectronHiddenBrowser({ electronLoader: fakeElectronLoader(record) })
    const snapshot = await browser.open('https://example.com/proceeder')
    expect(record.options).toMatchObject({
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, offscreen: true }
    })
    expect(record.loadedUrls).toEqual(['https://example.com/proceeder'])
    expect(record.scripts).toHaveLength(1)
    expect(record.scripts[0]).toContain('data-pw-ref')
    expect(snapshot).toMatchObject({
      url: 'https://example.com/proceeder',
      title: 'Proceeder home'
    })
    expect(snapshot.elements).toEqual([
      { ref: 'e0', role: 'searchbox', name: 'Search' },
      { ref: 'e1', role: 'link', name: 'Docs' }
    ])
    // Selectors stay in the in-memory map, off the public snapshot.
    expect(browser.selectorMap.get('e0')).toBe('body > input')
    expect(JSON.stringify(snapshot)).not.toContain('body > input')
    expect(record.destroyed).toBe(true)
  })

  it('destroys the window even when loadURL fails', async () => {
    const record: FakeWindowRecord = { options: {}, loadedUrls: [], scripts: [], destroyed: false }
    const browser = new ElectronHiddenBrowser({
      electronLoader: fakeElectronLoader(record, { loadError: new Error('ERR_NAME_NOT_RESOLVED') })
    })
    await expect(browser.open('https://missing.example/')).rejects.toMatchObject({ code: 'browser' })
    expect(record.destroyed).toBe(true)
    expect(record.scripts).toEqual([])
  })

  it('rejects non-http(s) URLs before touching Electron', async () => {
    let loaderCalls = 0
    const browser = new ElectronHiddenBrowser({
      electronLoader: async () => {
        loaderCalls += 1
        return {}
      }
    })
    await expect(browser.open('file:///etc/passwd')).rejects.toMatchObject({
      code: 'browser/invalid-request'
    })
    expect(loaderCalls).toBe(0)
  })

  it('search delegates to the injected search provider cascade', async () => {
    const fetchFn = (async () =>
      new Response(
        '<div class="result"><h2><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fx">X</a></h2><a class="result__snippet" href="https://example.com/x">snippet</a></div>',
        { status: 200 }
      )) as unknown as typeof fetch
    const browser = new ElectronHiddenBrowser({
      searchProvider: new KeylessSearchCascade({ fetchFn })
    })
    const page = await browser.search({ query: 'x' })
    expect(page.provider).toBe('duckduckgo')
    expect(page.results[0]?.url).toBe('https://example.com/x')
  })

  it('batch re-loads the last opened URL, runs acts in order, snapshots, destroys', async () => {
    const record: FakeWindowRecord = { options: {}, loadedUrls: [], scripts: [], destroyed: false }
    const browser = new ElectronHiddenBrowser({ electronLoader: fakeElectronLoader(record) })
    await browser.open('https://example.com/proceeder')
    const scriptsAfterOpen = record.scripts.length
    const snapshot = await browser.batch([
      { action: 'fill', ref: 'e0', value: 'hello batch' },
      { action: 'press', ref: 'e0', key: 'Enter' },
      { action: 'click', ref: 'e1' }
    ])
    // Batch reloaded the last opened URL in a fresh hidden window.
    expect(record.loadedUrls).toEqual([
      'https://example.com/proceeder',
      'https://example.com/proceeder'
    ])
    expect(record.options).toMatchObject({
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, offscreen: true }
    })
    // Acts ran sequentially, each followed by a snapshot refresh:
    // snapshot + (act + snapshot) x3 after the open snapshot.
    const batchScripts = record.scripts.slice(scriptsAfterOpen)
    expect(batchScripts).toHaveLength(7)
    expect(batchScripts[1]).toContain('"fill"')
    expect(batchScripts[1]).toContain('hello batch')
    expect(batchScripts[3]).toContain('"press"')
    expect(batchScripts[3]).toContain('Enter')
    expect(batchScripts[5]).toContain('"click"')
    expect(snapshot.elements).toEqual([
      { ref: 'e0', role: 'searchbox', name: 'Search' },
      { ref: 'e1', role: 'link', name: 'Docs' }
    ])
    // Window destroyed (finally) even though open() already destroyed its own.
    expect(record.destroyed).toBe(true)
  })

  it('batch accepts an explicit URL without a prior open; rejects bad batches', async () => {
    const record: FakeWindowRecord = { options: {}, loadedUrls: [], scripts: [], destroyed: false }
    const browser = new ElectronHiddenBrowser({ electronLoader: fakeElectronLoader(record) })
    const snapshot = await browser.batch([{ action: 'click', ref: 'e1' }], {
      url: 'https://example.com/direct'
    })
    expect(record.loadedUrls).toEqual(['https://example.com/direct'])
    expect(snapshot.url).toBe('https://example.com/proceeder')

    const fresh = new ElectronHiddenBrowser({ electronLoader: fakeElectronLoader(record) })
    await expect(fresh.batch([{ action: 'click', ref: 'e1' }])).rejects.toMatchObject({
      code: 'browser/invalid-request'
    })
    await expect(browser.batch([])).rejects.toMatchObject({ code: 'browser/invalid-request' })
    await expect(
      browser.batch(Array.from({ length: 21 }, () => ({ action: 'click' as const, ref: 'e0' })))
    ).rejects.toMatchObject({ code: 'browser/invalid-request' })
  })
})

describe('snapshot / act script helpers', () => {
  it('snapshotFromRaw strips selectors into the map and bounds the output', () => {
    const map = new Map<string, string>()
    const many = Array.from({ length: 500 }, (_, i) => ({
      ref: `e${i}`,
      role: 'button',
      name: `B${i}`,
      selector: `sel-${i}`
    }))
    const snapshot = snapshotFromRaw(
      { url: 'https://example.com/', title: 'T', text: 'x'.repeat(50_000), elements: many },
      map
    )
    expect(snapshot.text.length).toBeLessThanOrEqual(20_000)
    expect(snapshot.elements.length).toBeLessThanOrEqual(200)
    expect(map.get('e0')).toBe('sel-0')
    expect(snapshot.elements[0]).toEqual({ ref: 'e0', role: 'button', name: 'B0' })
  })

  it('buildActScript embeds selector, action and value safely', () => {
    const script = buildActScript({ ref: 'e7', selector: 'body > input', action: 'fill', value: 'a"b\\c' })
    expect(script).toContain('e7')
    expect(script).toContain('body > input')
    expect(script).toContain('fill')
    expect(script).toContain(JSON.stringify('a"b\\c'))
    expect(script).toContain('data-pw-ref')
  })

  it('buildActScript embeds a press key as keyboard events', () => {
    const script = buildActScript({ ref: 'e0', selector: 'body > input', action: 'press', key: 'Enter' })
    expect(script).toContain('"press"')
    expect(script).toContain('Enter')
    expect(script).toContain('KeyboardEvent')
    expect(script).toContain('keydown')
  })

  it('snapshotFromRaw rejects unreadable payloads with a typed error', () => {
    expect(() => snapshotFromRaw('nope')).toThrow()
    expect(() => snapshotFromRaw(null)).toThrow()
  })
})
