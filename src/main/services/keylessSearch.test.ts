/**
 * Offline tests for the keyless default search cascade.
 *
 * Every fixture below is a small saved-shape sample of the markup each
 * engine's no-JS results page carries today, and every fetch is a mock —
 * no live network. The cascade tests pin the three behaviors a user on a
 * fresh laptop depends on: a blocked first source (500, or DDG's 202
 * anomaly page) falls through to the next source, a source that ignores
 * its deadline is abandoned at the timeout instead of hanging the search,
 * and with no API key configured the plan is exactly the keyless cascade.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  clampSearchTimeoutMs,
  KEYLESS_SOURCE_IDS,
  parseBingHtml,
  parseBraveApiJson,
  parseBraveHtml,
  parseDuckDuckGoHtml,
  parseSearxngJson,
  planDefaultSearch,
  searchDefault
} from './keylessSearch'

const DDG_HTML = `
<html><body><div id="links">
  <div class="result results_links">
    <h2 class="result__title"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fcats%3Fx%3D1%26y%3D2&amp;rut=abc">Cats &amp; Dogs &#8212; A fu&#39;ide</a></h2>
    <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fcats">All about cats &amp; kittens.</a>
  </div>
  <div class="result results_links">
    <h2 class="result__title"><a href="https://html.duckduckgo.com/html/?q=cats" class="result__a">DuckDuckGo home (must be skipped)</a></h2>
  </div>
  <div class="result results_links">
    <h2 class="result__title"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fdogs">Dog breeds</a></h2>
    <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fdogs">Good boys, ranked.</a>
  </div>
</div></body></html>`

const bingCkHref = () => {
  const encoded = Buffer.from('https://example.net/second-result', 'utf8')
    .toString('base64url')
    .replace(/=+$/, '')
  return `https://www.bing.com/ck/a?!&&u=a1${encoded}&ntb=1`
}

const BING_HTML = `
<html><body><ol id="b_results">
  <li class="b_algo" data-id="1">
    <h2><a href="https://example.com/first-result" h="ID=SERP,1">First <b>Bing</b> result</a></h2>
    <div class="b_caption"><p class="b_lineclamp2">First snippet from Bing.</p></div>
  </li>
  <li class="b_algo" data-id="2">
    <h2><a href="${bingCkHref()}" h="ID=SERP,2">Second result via ck/a</a></h2>
    <p class="b_lineclamp2">Second snippet, unwrapped.</p>
  </li>
</ol></body></html>`

const BRAVE_HTML = `
<html><body><div id="results">
  <div class="snippet web" data-type="web">
    <a href="https://example.com/brave-first" class="result-header">
      <div class="title search_snippet_title">Brave first hit</div>
    </a>
    <div class="snippet-description">Brave first snippet.</div>
  </div>
  <div class="snippet web" data-type="web">
    <a href="https://search.brave.com/go/v1#encrypted-blob-that-needs-js" class="result-header">
      <div class="title">Cloaked link (must be skipped)</div>
    </a>
    <div class="snippet-description">Cannot be resolved without JavaScript.</div>
  </div>
</div></body></html>`

const DDG_CHALLENGE_HTML = `<html><head><title>DuckDuckGo</title></head><body><div class="anomaly">Please enable JavaScript and cookies to continue.</div></body></html>`

function htmlResponse(body: string, status = 200): Response {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } })
}

function hostOf(url: string): string {
  return new URL(url).hostname
}

describe('planDefaultSearch — keyless by default', () => {
  it('uses exactly the keyless cascade when no key or root is configured', () => {
    expect(planDefaultSearch()).toEqual([...KEYLESS_SOURCE_IDS])
    expect(planDefaultSearch({})).toEqual(['duckduckgo-html', 'bing-html', 'brave-html'])
    expect(planDefaultSearch({ braveKey: '   ', searxngRoot: '' })).toEqual([...KEYLESS_SOURCE_IDS])
  })

  it('puts a configured Brave key first, keyless cascade still behind it', () => {
    expect(planDefaultSearch({ braveKey: 'test-key' })).toEqual([
      'brave-api',
      'duckduckgo-html',
      'bing-html',
      'brave-html'
    ])
  })

  it('puts a configured self-hosted SearXNG root first, keyless behind it', () => {
    expect(planDefaultSearch({ searxngRoot: 'http://127.0.0.1:8888' })).toEqual([
      'searxng',
      'duckduckgo-html',
      'bing-html',
      'brave-html'
    ])
  })

  it('clamps per-source timeouts to a ceiling of 8000ms', () => {
    expect(clampSearchTimeoutMs(undefined)).toBe(8000)
    expect(clampSearchTimeoutMs(60_000)).toBe(8000)
    expect(clampSearchTimeoutMs(250)).toBe(250)
    expect(clampSearchTimeoutMs(0)).toBe(8000)
    expect(clampSearchTimeoutMs(Number.NaN)).toBe(8000)
  })
})

describe('HTML parsers (saved-shape fixtures)', () => {
  it('parses DuckDuckGo HTML: unwraps uddg, decodes entities, skips engine links', () => {
    const results = parseDuckDuckGoHtml(DDG_HTML, 8)
    expect(results).toHaveLength(2)
    expect(results[0]).toEqual({
      title: "Cats & Dogs — A fu'ide",
      url: 'https://example.com/cats?x=1&y=2',
      snippet: 'All about cats & kittens.',
      engine: 'DuckDuckGo'
    })
    expect(results[1].url).toBe('https://example.org/dogs')
    expect(results[1].snippet).toBe('Good boys, ranked.')
  })

  it('parses Bing HTML: li.b_algo blocks and ck/a redirect unwrapping', () => {
    const results = parseBingHtml(BING_HTML, 8)
    expect(results).toHaveLength(2)
    expect(results[0]).toEqual({
      title: 'First Bing result',
      url: 'https://example.com/first-result',
      snippet: 'First snippet from Bing.',
      engine: 'Bing'
    })
    expect(results[1].url).toBe('https://example.net/second-result')
    expect(results[1].snippet).toBe('Second snippet, unwrapped.')
  })

  it('parses Brave HTML: snippet blocks, and skips cloaked /go/v1 links', () => {
    const results = parseBraveHtml(BRAVE_HTML, 8)
    expect(results).toEqual([
      {
        title: 'Brave first hit',
        url: 'https://example.com/brave-first',
        snippet: 'Brave first snippet.',
        engine: 'Brave'
      }
    ])
  })

  it('parses to [] (not garbage) on challenge pages with no result blocks', () => {
    expect(parseDuckDuckGoHtml(DDG_CHALLENGE_HTML, 8)).toEqual([])
    expect(parseBingHtml('<html><body><div>verify you are human</div></body></html>', 8)).toEqual([])
    expect(parseBraveHtml('<html><body>checking your browser</body></html>', 8)).toEqual([])
  })

  it('respects the limit', () => {
    expect(parseDuckDuckGoHtml(DDG_HTML, 1)).toHaveLength(1)
    expect(parseBingHtml(BING_HTML, 1)).toHaveLength(1)
  })
})

describe('JSON parsers (configured providers)', () => {
  it('parses Brave API JSON results', () => {
    const results = parseBraveApiJson(
      { web: { results: [{ title: 'A', url: 'https://example.com/a', description: 'Alpha' }] } },
      8
    )
    expect(results).toEqual([{ title: 'A', url: 'https://example.com/a', snippet: 'Alpha', engine: 'Brave' }])
  })

  it('parses self-hosted SearXNG JSON results', () => {
    const results = parseSearxngJson(
      { results: [{ title: 'S', url: 'https://example.com/s', content: 'Sigma' }] },
      8
    )
    expect(results).toEqual([{ title: 'S', url: 'https://example.com/s', snippet: 'Sigma', engine: 'SearXNG' }])
  })
})

describe('searchDefault cascade (mocked fetch, no live network)', () => {
  it('answers from DuckDuckGo HTML with no key configured', async () => {
    const fetchImpl = vi.fn(async () => htmlResponse(DDG_HTML))
    const outcome = await searchDefault('cats', 8, { fetchImpl })
    expect(outcome.source).toBe('duckduckgo-html')
    expect(outcome.engine).toBe('DuckDuckGo HTML')
    expect(outcome.results[0]?.url).toBe('https://example.com/cats?x=1&y=2')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const calledUrl = String(fetchImpl.mock.calls[0]?.[0])
    expect(hostOf(calledUrl)).toBe('html.duckduckgo.com')
  })

  it('falls through when the first source answers HTTP 500', async () => {
    const calls: string[] = []
    const fetchImpl = vi.fn(async (url: string) => {
      calls.push(hostOf(url))
      if (hostOf(url) === 'html.duckduckgo.com') return htmlResponse('boom', 500)
      return htmlResponse(BING_HTML)
    })
    const outcome = await searchDefault('cats', 8, { fetchImpl })
    expect(outcome.source).toBe('bing-html')
    expect(outcome.results[0]?.title).toBe('First Bing result')
    expect(calls).toEqual(['html.duckduckgo.com', 'www.bing.com'])
  })

  it('falls through when DuckDuckGo answers its 202 anomaly challenge page', async () => {
    const fetchImpl = vi.fn(async (url: string) =>
      hostOf(url) === 'html.duckduckgo.com' ? htmlResponse(DDG_CHALLENGE_HTML, 202) : htmlResponse(BING_HTML)
    )
    const outcome = await searchDefault('cats', 8, { fetchImpl })
    expect(outcome.source).toBe('bing-html')
  })

  it('abandons a source at its timeout and tries the next one', async () => {
    const hanging = (_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          const abortError = new Error('The operation was aborted')
          abortError.name = 'AbortError'
          reject(abortError)
        })
      })
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      if (hostOf(url) === 'html.duckduckgo.com') return hanging(url, init)
      return htmlResponse(BING_HTML)
    })
    const started = Date.now()
    const outcome = await searchDefault('cats', 8, { fetchImpl, timeoutMs: 20 })
    expect(Date.now() - started).toBeLessThan(2000)
    expect(outcome.source).toBe('bing-html')
  })

  it('times out even when the transport ignores the abort signal', async () => {
    const never = () => new Promise<Response>(() => undefined)
    const fetchImpl = vi.fn(async (url: string) => {
      if (hostOf(url) !== 'search.brave.com') return never()
      return htmlResponse(BRAVE_HTML)
    })
    const outcome = await searchDefault('cats', 8, { fetchImpl, timeoutMs: 20 })
    expect(outcome.source).toBe('brave-html')
    expect(outcome.results[0]?.url).toBe('https://example.com/brave-first')
  })

  it('names every failed source when nothing answers, without leaking the query', async () => {
    const fetchImpl = vi.fn(async () => htmlResponse('nope', 429))
    await expect(searchDefault('secret-kitten-query', 8, { fetchImpl })).rejects.toThrow(
      /Keyless search failed \(DuckDuckGo HTML: HTTP 429; Bing HTML: HTTP 429; Brave HTML: HTTP 429\)/
    )
    await expect(searchDefault('secret-kitten-query', 8, { fetchImpl })).rejects.not.toThrow(
      /secret-kitten-query/
    )
  })

  it('rejects an empty query instead of searching for nothing', async () => {
    const fetchImpl = vi.fn(async () => htmlResponse(DDG_HTML))
    await expect(searchDefault('   ', 8, { fetchImpl })).rejects.toThrow(/No search query given/)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('uses the configured Brave API key first, as a header to the fixed API host', async () => {
    const seen: { url: string; token: unknown }[] = []
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      seen.push({ url, token: (init.headers as Record<string, string>)?.['X-Subscription-Token'] })
      return new Response(
        JSON.stringify({ web: { results: [{ title: 'API hit', url: 'https://example.com/api', description: 'Via key' }] } }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    })
    const outcome = await searchDefault('cats', 8, { fetchImpl, braveKey: 'test-key-123' })
    expect(outcome.source).toBe('brave-api')
    expect(outcome.results[0]?.url).toBe('https://example.com/api')
    expect(hostOf(seen[0]?.url ?? '')).toBe('api.search.brave.com')
    expect(seen[0]?.token).toBe('test-key-123')
    expect(seen[0]?.url).not.toContain('test-key-123')
  })

  it('degrades from a failing keyed Brave API to the keyless cascade', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (hostOf(url) === 'api.search.brave.com') return htmlResponse('bad key', 401)
      return htmlResponse(DDG_HTML)
    })
    const outcome = await searchDefault('cats', 8, { fetchImpl, braveKey: 'wrong-key' })
    expect(outcome.source).toBe('duckduckgo-html')
  })

  it('refuses a SearXNG root the egress guard rejects (metadata address)', async () => {
    const fetchImpl = vi.fn(async () => htmlResponse(DDG_HTML))
    const outcome = await searchDefault('cats', 8, {
      fetchImpl,
      searxngRoot: 'http://169.254.169.254'
    })
    // The refused root is skipped (counted as a failed source), DDG answers.
    expect(outcome.source).toBe('duckduckgo-html')
    expect(fetchImpl.mock.calls.some(([url]) => String(url).includes('169.254.169.254'))).toBe(false)
  })
})
