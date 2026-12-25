/**
 * Keyless search cascade: DuckDuckGo HTML -> Bing HTML -> Brave HTML.
 *
 * Each attempt is a plain GET through the injected `fetchFn` with a
 * bounded timeout (and the caller's AbortSignal), parsed by the small
 * hand-rolled HTML readers below (no new dependencies). The first
 * provider that returns at least one parsed result wins; a provider that
 * errors, times out, or parses to nothing falls through to the next.
 * When every provider fails the cascade throws a typed
 * `ProceedError('browser', …)` naming each failure — it never returns
 * partial or fabricated results.
 */
import { ProceedError } from '@shared/proceeder/core'
import type {
  BrowserSearchRequest,
  BrowserSearchResult,
  BrowserSearchResultPage
} from '@shared/proceeder/browser'

export type SearchProviderId = 'duckduckgo' | 'bing' | 'brave'

export const SEARCH_PROVIDER_IDS: readonly SearchProviderId[] = ['duckduckgo', 'bing', 'brave']

export const DEFAULT_SEARCH_TIMEOUT_MS = 8_000
export const DEFAULT_SEARCH_MAX_RESULTS = 8
export const MAX_SEARCH_RESULTS = 20

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36 Proceeder/1.0'

export interface SearchProvidersDeps {
  fetchFn?: typeof fetch
  /** Per-provider timeout in ms. Default 8000. */
  timeoutMs?: number
  userAgent?: string
}

export function clampMaxResults(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_SEARCH_MAX_RESULTS
  return Math.min(MAX_SEARCH_RESULTS, Math.max(1, Math.floor(value)))
}

/* ------------------------------------------------------------------ */
/* Text hygiene helpers                                                */
/* ------------------------------------------------------------------ */

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  copy: '©',
  reg: '®',
  trade: '™',
  laquo: '«',
  raquo: '»'
}

export function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => safeCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => safeCodePoint(parseInt(dec, 10)))
    .replace(/&([a-zA-Z][a-zA-Z0-9]+);/g, (match, name: string) => {
      // Own-property lookup: `&constructor;` must stay literal text, not
      // resolve a function from Object.prototype.
      const lower = name.toLowerCase()
      return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, lower)
        ? NAMED_ENTITIES[lower]!
        : match
    })
}

function safeCodePoint(code: number): string {
  if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return ''
  try {
    return String.fromCodePoint(code)
  } catch {
    return ''
  }
}

/** Strip tags, decode entities, and collapse whitespace to single spaces. */
export function htmlToText(html: string): string {
  const withoutScripts = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, ' ')
  const spaced = withoutScripts.replace(/<[^>]+>/g, ' ')
  return decodeHtmlEntities(spaced).replace(/\s+/g, ' ').trim()
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text
}

function attrValue(attrs: string, name: string): string | null {
  const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(attrs)
  if (!match) return null
  return decodeHtmlEntities(match[1] ?? match[2] ?? match[3] ?? '')
}

/* ------------------------------------------------------------------ */
/* URL handling                                                        */
/* ------------------------------------------------------------------ */

/**
 * Resolve a result href against the provider base and unwrap redirect
 * wrappers (DuckDuckGo `//duckduckgo.com/l/?uddg=…`). Returns null for
 * non-http(s) targets (javascript:, mailto:, data:, …).
 */
export function normalizeResultUrl(href: string, baseUrl: string): string | null {
  const trimmed = href.trim()
  if (!trimmed || trimmed.startsWith('#')) return null
  let url: URL
  try {
    url = new URL(trimmed, baseUrl)
  } catch {
    return null
  }
  const uddg = url.searchParams.get('uddg')
  if (uddg) {
    try {
      url = new URL(decodeURIComponent(uddg))
    } catch {
      return null
    }
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  return url.toString()
}

function isProviderInternalUrl(url: string, provider: SearchProviderId): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase()
    if (provider === 'duckduckgo' && (host.endsWith('duckduckgo.com') || host.endsWith('duckduckgo.io'))) return true
    if (provider === 'bing' && (host.endsWith('bing.com') || host.endsWith('microsoft.com'))) return true
    if (provider === 'brave' && host.endsWith('brave.com')) return true
    return false
  } catch {
    return true
  }
}

/* ------------------------------------------------------------------ */
/* Anchor scanning                                                     */
/* ------------------------------------------------------------------ */

interface AnchorHit {
  href: string
  className: string
  innerHtml: string
  title: string
  index: number
  end: number
}

function findAnchors(html: string): AnchorHit[] {
  const anchors: AnchorHit[] = []
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi
  let match: RegExpExecArray | null
  while ((match = re.exec(html)) !== null) {
    const attrs = match[1] ?? ''
    const href = attrValue(attrs, 'href') ?? ''
    anchors.push({
      href,
      className: attrValue(attrs, 'class') ?? '',
      innerHtml: match[2] ?? '',
      title: htmlToText(match[2] ?? ''),
      index: match.index,
      end: match.index + match[0].length
    })
  }
  return anchors
}

function dedupeAndLimit(results: BrowserSearchResult[], maxResults: number): BrowserSearchResult[] {
  const seen = new Set<string>()
  const out: BrowserSearchResult[] = []
  for (const result of results) {
    if (!result.title || !result.url) continue
    const key = result.url.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(result)
    if (out.length >= maxResults) break
  }
  return out
}

/** Next snippet-classed element's text after `fromIndex`, bounded by `toIndex`. */
function snippetAfter(
  html: string,
  fromIndex: number,
  toIndex: number,
  snippetClassHints: string[]
): string {
  const window = html.slice(fromIndex, Math.min(toIndex, fromIndex + 4000))
  for (const hint of snippetClassHints) {
    const re = new RegExp(
      `<(?:a|div|p|span)\\b[^>]*class="[^"]*${hint}[^"]*"[^>]*>([\\s\\S]*?)<\\/(?:a|div|p|span)\\s*>`,
      'i'
    )
    const match = re.exec(window)
    if (match) {
      const text = htmlToText(match[1] ?? '')
      if (text) return truncate(text, 500)
    }
  }
  return ''
}

/* ------------------------------------------------------------------ */
/* Provider parsers (own HTML readers, no DOM dependency)              */
/* ------------------------------------------------------------------ */

export function parseDuckDuckGoHtml(
  html: string,
  maxResults: number = DEFAULT_SEARCH_MAX_RESULTS
): BrowserSearchResult[] {
  const base = 'https://html.duckduckgo.com/html/'
  const anchors = findAnchors(html)
  const results: BrowserSearchResult[] = []
  const titleAnchors = anchors.filter((a) => a.className.includes('result__a'))
  titleAnchors.forEach((anchor, i) => {
    const url = normalizeResultUrl(anchor.href, base)
    if (!url) return
    const nextIndex = titleAnchors[i + 1]?.index ?? html.length
    const snippet = snippetAfter(html, anchor.end, nextIndex, ['result__snippet'])
    results.push({ title: anchor.title, url, snippet, provider: 'duckduckgo' })
  })
  if (results.length > 0) return dedupeAndLimit(results, maxResults)
  return parseGenericAnchors(html, 'duckduckgo', base, maxResults)
}

export function parseBingHtml(
  html: string,
  maxResults: number = DEFAULT_SEARCH_MAX_RESULTS
): BrowserSearchResult[] {
  const base = 'https://www.bing.com/search'
  const results: BrowserSearchResult[] = []
  // Primary: <li class="b_algo"> blocks, title in <h2><a>, snippet in <p>.
  const blockRe = /<li\b[^>]*class="[^"]*\bb_algo\b[^"]*"[^>]*>([\s\S]*?)<\/li\s*>/gi
  let block: RegExpExecArray | null
  while ((block = blockRe.exec(html)) !== null) {
    const inner = block[1] ?? ''
    const h2 = /<h2\b[^>]*>([\s\S]*?)<\/h2\s*>/i.exec(inner)
    const anchorScope = h2?.[1] ?? inner
    const anchor = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/i.exec(anchorScope)
    if (!anchor) continue
    const url = normalizeResultUrl(attrValue(anchor[1] ?? '', 'href') ?? '', base)
    if (!url) continue
    const title = htmlToText(anchor[2] ?? '')
    const paragraph = /<p\b[^>]*>([\s\S]*?)<\/p\s*>/i.exec(inner)
    const snippet = paragraph ? truncate(htmlToText(paragraph[1] ?? ''), 500) : ''
    results.push({ title, url, snippet, provider: 'bing' })
  }
  const cleaned = dedupeAndLimit(results, maxResults)
  if (cleaned.length > 0) return cleaned
  return parseGenericAnchors(html, 'bing', base, maxResults)
}

export function parseBraveHtml(
  html: string,
  maxResults: number = DEFAULT_SEARCH_MAX_RESULTS
): BrowserSearchResult[] {
  const base = 'https://search.brave.com/search'
  const anchors = findAnchors(html)
  const results: BrowserSearchResult[] = []
  const titleAnchors = anchors.filter(
    (a) => a.className.includes('result-header') || a.className.includes('result-title')
  )
  titleAnchors.forEach((anchor, i) => {
    const url = normalizeResultUrl(anchor.href, base)
    if (!url) return
    const nextIndex = titleAnchors[i + 1]?.index ?? html.length
    const snippet = snippetAfter(html, anchor.end, nextIndex, [
      'snippet-description',
      'result-snippet',
      'snippet-content'
    ])
    results.push({ title: anchor.title, url, snippet, provider: 'brave' })
  })
  if (results.length > 0) return dedupeAndLimit(results, maxResults)
  return parseGenericAnchors(html, 'brave', base, maxResults)
}

/**
 * Fallback reader shared by all providers: every external http(s) anchor
 * with a non-empty title becomes a result; the snippet is the text that
 * follows the anchor up to the next anchor (bounded, tag-stripped).
 */
export function parseGenericAnchors(
  html: string,
  provider: SearchProviderId,
  baseUrl: string,
  maxResults: number = DEFAULT_SEARCH_MAX_RESULTS
): BrowserSearchResult[] {
  const anchors = findAnchors(html)
  const results: BrowserSearchResult[] = []
  anchors.forEach((anchor, i) => {
    if (!anchor.title) return
    const url = normalizeResultUrl(anchor.href, baseUrl)
    if (!url || isProviderInternalUrl(url, provider)) return
    const nextIndex = anchors[i + 1]?.index ?? Math.min(html.length, anchor.end + 2000)
    const tail = html.slice(anchor.end, Math.min(nextIndex, anchor.end + 2000))
    const snippet = truncate(htmlToText(tail), 500)
    results.push({ title: anchor.title, url, snippet, provider })
  })
  return dedupeAndLimit(results, maxResults)
}

export function parseSearchHtml(
  provider: SearchProviderId,
  html: string,
  maxResults: number = DEFAULT_SEARCH_MAX_RESULTS
): BrowserSearchResult[] {
  if (provider === 'duckduckgo') return parseDuckDuckGoHtml(html, maxResults)
  if (provider === 'bing') return parseBingHtml(html, maxResults)
  return parseBraveHtml(html, maxResults)
}

/* ------------------------------------------------------------------ */
/* Cascade                                                             */
/* ------------------------------------------------------------------ */

function buildProviderUrl(provider: SearchProviderId, query: string): string {
  const q = encodeURIComponent(query)
  if (provider === 'duckduckgo') return `https://html.duckduckgo.com/html/?q=${q}`
  if (provider === 'bing') return `https://www.bing.com/search?q=${q}`
  return `https://search.brave.com/search?q=${q}`
}

interface AttemptOutcome {
  provider: SearchProviderId
  results?: BrowserSearchResult[]
  error?: string
}

async function attemptProvider(
  provider: SearchProviderId,
  req: BrowserSearchRequest,
  deps: SearchProvidersDeps,
  maxResults: number
): Promise<AttemptOutcome> {
  const fetchFn = deps.fetchFn ?? globalThis.fetch
  if (typeof fetchFn !== 'function') {
    return { provider, error: 'no fetch implementation available' }
  }
  const timeoutMs = deps.timeoutMs ?? DEFAULT_SEARCH_TIMEOUT_MS
  const controller = new AbortController()
  let timedOut = false
  const onCallerAbort = (): void => controller.abort()
  if (req.signal) {
    if (req.signal.aborted) return { provider, error: 'aborted by caller' }
    req.signal.addEventListener('abort', onCallerAbort, { once: true })
  }
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  try {
    const response = await fetchFn(buildProviderUrl(provider, req.query), {
      method: 'GET',
      headers: {
        accept: 'text/html,application/xhtml+xml',
        'accept-language': 'en-US,en;q=0.9',
        'user-agent': deps.userAgent ?? DEFAULT_USER_AGENT
      },
      signal: controller.signal
    })
    const status = typeof (response as { status?: unknown })?.status === 'number'
      ? (response as { status: number }).status
      : response?.ok
        ? 200
        : 500
    const ok = typeof response?.ok === 'boolean' ? response.ok : status >= 200 && status < 300
    if (!ok) return { provider, error: `HTTP ${status}` }
    const html = await response.text()
    const results = parseSearchHtml(provider, html, maxResults)
    if (results.length === 0) return { provider, error: 'no results parsed' }
    return { provider, results }
  } catch (error) {
    if (timedOut) return { provider, error: `timed out after ${timeoutMs}ms` }
    if (controller.signal.aborted) return { provider, error: 'aborted' }
    const message = error instanceof Error ? error.message : String(error)
    return { provider, error: message.slice(0, 300) }
  } finally {
    clearTimeout(timer)
    if (req.signal) req.signal.removeEventListener('abort', onCallerAbort)
  }
}

/**
 * Search through the keyless cascade. Throws
 * `ProceedError('browser', …)` — never a partial page — when the query
 * is empty or every provider fails.
 */
export async function searchWithCascade(
  req: BrowserSearchRequest,
  deps: SearchProvidersDeps = {}
): Promise<BrowserSearchResultPage> {
  const query = typeof req?.query === 'string' ? req.query.trim() : ''
  if (!query) {
    throw new ProceedError('browser', 'Browser search requires a non-empty query.')
  }
  if (req.signal?.aborted) {
    throw new ProceedError('browser', 'Browser search aborted.')
  }
  const maxResults = clampMaxResults(req.maxResults)
  const failures: string[] = []
  for (const provider of SEARCH_PROVIDER_IDS) {
    if (req.signal?.aborted) {
      throw new ProceedError('browser', 'Browser search aborted.')
    }
    const outcome = await attemptProvider(provider, req, deps, maxResults)
    if (outcome.results && outcome.results.length > 0) {
      return { query, provider, results: outcome.results }
    }
    failures.push(`${provider}: ${outcome.error ?? 'unknown failure'}`)
    if (outcome.error === 'aborted by caller' || outcome.error === 'aborted') {
      throw new ProceedError('browser', 'Browser search aborted.')
    }
  }
  throw new ProceedError(
    'browser',
    `Browser search failed on all keyless providers (${SEARCH_PROVIDER_IDS.join(', ')}). ${failures.join('; ')}`
  )
}

/** Headless search port backed by the keyless cascade. */
export class KeylessSearchCascade {
  private readonly deps: SearchProvidersDeps

  constructor(deps: SearchProvidersDeps = {}) {
    this.deps = deps
  }

  async search(req: BrowserSearchRequest): Promise<BrowserSearchResultPage> {
    return searchWithCascade(req, this.deps)
  }
}

export function createKeylessSearchProvider(deps: SearchProvidersDeps = {}): KeylessSearchCascade {
  return new KeylessSearchCascade(deps)
}
