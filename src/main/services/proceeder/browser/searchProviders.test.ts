import { describe, expect, it } from 'vitest'
import { ProceedError } from '@shared/proceeder/core'
import {
  KeylessSearchCascade,
  decodeHtmlEntities,
  parseBingHtml,
  parseBraveHtml,
  parseDuckDuckGoHtml,
  searchWithCascade
} from './searchProviders'

const DDG_HTML = `
<html><body>
<div class="results">
  <div class="result">
    <h2><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fproceeder&amp;rut=abc123">Proceeder &amp; Friends</a></h2>
    <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fproceeder">The <b>Proceeder</b> overview &#8212; docs &amp; guide.</a>
  </div>
  <div class="result">
    <h2><a href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fguide" class="result__a">Guide to Proceeder</a></h2>
    <a class="result__snippet" href="https://example.org/guide">A step-by-step guide.</a>
  </div>
</div>
</body></html>`

const BING_HTML = `
<html><body><ol id="b_results">
  <li class="b_algo"><h2><a href="https://example.com/bing-one" target="_blank">Bing One &amp; Co</a></h2><p>First bing snippet with &quot;quotes&quot;.</p></li>
  <li class="b_algo"><h2><a href="https://example.com/bing-two">Bing Two</a></h2><p>Second bing snippet.</p></li>
</ol></body></html>`

const BRAVE_HTML = `
<html><body>
<div class="snippet">
  <a href="https://example.com/brave-one" class="result-header">Brave One</a>
  <div class="snippet-description">Brave first snippet.</div>
</div>
<div class="snippet">
  <a href="https://example.com/brave-two" class="result-header">Brave Two</a>
  <div class="snippet-description">Brave second snippet.</div>
</div>
</body></html>`

function htmlResponse(html: string, status = 200): Response {
  return new Response(html, { status, headers: { 'content-type': 'text/html; charset=utf-8' } })
}

describe('search HTML parsers', () => {
  it('duckduckgo: unwraps uddg redirects, decodes entities, pairs snippets', () => {
    const results = parseDuckDuckGoHtml(DDG_HTML, 8)
    expect(results).toHaveLength(2)
    expect(results[0]).toMatchObject({
      title: 'Proceeder & Friends',
      url: 'https://example.com/proceeder',
      provider: 'duckduckgo'
    })
    expect(results[0]?.snippet).toContain('Proceeder overview')
    expect(results[0]?.snippet).toContain('—')
    expect(results[1]?.url).toBe('https://example.org/guide')
    expect(results[1]?.snippet).toBe('A step-by-step guide.')
  })

  it('bing: reads b_algo blocks with h2 titles and p snippets', () => {
    const results = parseBingHtml(BING_HTML, 8)
    expect(results).toHaveLength(2)
    expect(results[0]).toMatchObject({
      title: 'Bing One & Co',
      url: 'https://example.com/bing-one',
      snippet: 'First bing snippet with "quotes".',
      provider: 'bing'
    })
    expect(results[1]?.title).toBe('Bing Two')
  })

  it('brave: reads result-header anchors and snippet-description text', () => {
    const results = parseBraveHtml(BRAVE_HTML, 8)
    expect(results).toHaveLength(2)
    expect(results[0]).toMatchObject({
      title: 'Brave One',
      url: 'https://example.com/brave-one',
      snippet: 'Brave first snippet.',
      provider: 'brave'
    })
  })

  it('empty and junk pages parse to zero results (cascade falls through)', () => {
    expect(parseDuckDuckGoHtml('<html><body>no results</body></html>', 8)).toEqual([])
    expect(parseBingHtml('', 8)).toEqual([])
    expect(parseBraveHtml('<html></html>', 8)).toEqual([])
  })

  it('entity decoding never resolves names from the Object prototype chain', () => {
    expect(decodeHtmlEntities('&constructor; &toString; &amp; &lt;')).toBe(
      '&constructor; &toString; & <'
    )
  })
})

describe('keyless search cascade', () => {
  it('first provider wins and later providers are never called', async () => {
    const urls: string[] = []
    const fetchFn = (async (url: unknown) => {
      urls.push(String(url))
      return htmlResponse(DDG_HTML)
    }) as unknown as typeof fetch
    const page = await searchWithCascade({ query: 'proceeder' }, { fetchFn })
    expect(page.provider).toBe('duckduckgo')
    expect(page.query).toBe('proceeder')
    expect(page.results).toHaveLength(2)
    expect(urls).toHaveLength(1)
    expect(urls[0]).toContain('html.duckduckgo.com')
    expect(urls[0]).toContain('q=proceeder')
  })

  it('cascades duckduckgo -> bing on HTTP failure, then bing -> brave on empty parse', async () => {
    const urls: string[] = []
    const fetchFn = (async (url: unknown) => {
      const raw = String(url)
      urls.push(raw)
      if (raw.includes('duckduckgo.com')) return htmlResponse('boom', 500)
      if (raw.includes('bing.com')) return htmlResponse(BING_HTML)
      return htmlResponse(BRAVE_HTML)
    }) as unknown as typeof fetch
    const page = await searchWithCascade({ query: 'cascade test' }, { fetchFn })
    expect(page.provider).toBe('bing')
    expect(page.results[0]?.title).toBe('Bing One & Co')
    expect(urls).toHaveLength(2)
    expect(urls[1]).toContain('bing.com')
  })

  it('reaches brave when duckduckgo throws and bing parses empty', async () => {
    const fetchFn = (async (url: unknown) => {
      const raw = String(url)
      if (raw.includes('duckduckgo.com')) throw new Error('network down')
      if (raw.includes('bing.com')) return htmlResponse('<html><body>nothing</body></html>')
      return htmlResponse(BRAVE_HTML)
    }) as unknown as typeof fetch
    const provider = new KeylessSearchCascade({ fetchFn })
    const page = await provider.search({ query: 'brave please' })
    expect(page.provider).toBe('brave')
    expect(page.results).toHaveLength(2)
  })

  it('total failure throws a typed browser error naming every provider, never partial results', async () => {
    const fetchFn = (async (url: unknown) => {
      const raw = String(url)
      if (raw.includes('duckduckgo.com')) throw new Error('dns failed')
      if (raw.includes('bing.com')) return htmlResponse('nope', 503)
      return htmlResponse('<html></html>')
    }) as unknown as typeof fetch
    const error = await searchWithCascade({ query: 'doomed' }, { fetchFn }).then(
      () => null,
      (e: unknown) => e
    )
    expect(error).toBeInstanceOf(ProceedError)
    expect((error as ProceedError).code).toBe('browser')
    const message = (error as Error).message
    expect(message).toContain('duckduckgo')
    expect(message).toContain('bing')
    expect(message).toContain('brave')
    expect(message).toContain('dns failed')
    expect(message).toContain('HTTP 503')
  })

  it('bounded timeout aborts a hanging provider and still fails typed', async () => {
    const fetchFn = (async (_url: unknown, init?: { signal?: AbortSignal }) => {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => {
            const err = new Error('aborted')
            err.name = 'AbortError'
            reject(err)
          },
          { once: true }
        )
      })
    }) as unknown as typeof fetch
    const started = Date.now()
    const error = await searchWithCascade({ query: 'hang' }, { fetchFn, timeoutMs: 25 }).then(
      () => null,
      (e: unknown) => e
    )
    expect(Date.now() - started).toBeLessThan(5_000)
    expect((error as ProceedError).code).toBe('browser')
    expect((error as Error).message).toContain('timed out')
  })

  it('pre-aborted signal fails fast without fetching', async () => {
    let calls = 0
    const fetchFn = (async () => {
      calls += 1
      return htmlResponse(DDG_HTML)
    }) as unknown as typeof fetch
    const controller = new AbortController()
    controller.abort()
    await expect(searchWithCascade({ query: 'x', signal: controller.signal }, { fetchFn })).rejects.toMatchObject({
      code: 'browser'
    })
    expect(calls).toBe(0)
  })

  it('empty query is a typed invalid read, not a fetch', async () => {
    let calls = 0
    const fetchFn = (async () => {
      calls += 1
      return htmlResponse(DDG_HTML)
    }) as unknown as typeof fetch
    await expect(searchWithCascade({ query: '   ' }, { fetchFn })).rejects.toMatchObject({ code: 'browser' })
    expect(calls).toBe(0)
  })

  it('respects maxResults', async () => {
    const fetchFn = (async () => htmlResponse(DDG_HTML)) as unknown as typeof fetch
    const page = await searchWithCascade({ query: 'proceeder', maxResults: 1 }, { fetchFn })
    expect(page.results).toHaveLength(1)
  })
})
