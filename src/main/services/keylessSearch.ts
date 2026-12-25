/**
 * Keyless default web search — the light path, no API key, no browser binary.
 *
 * WHY THIS EXISTS. The search router used to try the hidden search-browser
 * channel (a ~300 MB stealth Firefox build that must be fetched separately)
 * FIRST, and only then fall back to plain requests. On a laptop without that
 * build installed, every search paid the install check and then landed on a
 * raw, unguarded `fetch` anyway. This module inverts that: a small cascade
 * of keyless HTML sources runs first, through the same DNS-classified,
 * pinned egress boundary (`safeEgressFetch`) that `web_fetch` already uses,
 * and the search browser stays where it belongs — the fallback for pages
 * that genuinely need JavaScript.
 *
 * SOURCE ORDER (checked against current, 2026 behavior; re-check before
 * trusting it again, these pages change without notice):
 *   1. DuckDuckGo HTML (`html.duckduckgo.com/html/`) — a server-rendered,
 *      no-JS results page, so one plain request carries parseable results
 *      and no `vqd` token handshake is needed for the first page. It also
 *      rate-limits hard (HTTP 202 + anomaly challenge, worst from datacenter
 *      ranges and bursts); a desktop UA plus a browser `Accept` header is
 *      the difference between a 200 and a 202 in current reports, which is
 *      why both are sent. A 202/challenge page parses to zero results here
 *      and the cascade moves on — that is the honest signal, not an error
 *      to disguise.
 *   2. Bing HTML (`www.bing.com/search`) — tidy `li.b_algo` blocks and
 *      mostly direct result URLs, with the lightest anti-bot of the major
 *      engines from a clean IP. It still answers flagged requests with a
 *      200 challenge shell (also zero parseable results -> next source),
 *      and its official Search API was retired in August 2025, so this
 *      public page is the only no-key route left.
 *   3. Brave HTML (`search.brave.com/search`) — Brave runs its own index,
 *      but since late 2026 it rate-limits non-browser clients (403/429)
 *      and cloaks result links behind encrypted `/go/v1` redirects that
 *      need JavaScript to resolve, so a plain fetch often cannot yield a
 *      usable URL. The parser keeps whatever direct links a no-JS page
 *      still carries and skips cloaked ones; it is last for that reason.
 *
 * DELIBERATELY NOT DEFAULTS. Mojeek's terms prohibit automated access
 * unless you are an authorised API user (and its SERP answers bots with a
 * proof-of-work CAPTCHA), and a hardcoded list of public SearXNG instances
 * would hammer volunteers' servers, leak every query to a stranger's
 * logging policy we cannot see, and break whenever an instance disables
 * JSON for bots. A SearXNG the user runs themselves still works: pass
 * `searxngRoot` and it is tried first, through the pinned egress fetch
 * with loopback allowed — the same posture the engine webSearch module
 * uses for that one user-chosen host. Likewise a Brave API key, when one
 * is configured, is tried first as a header-only call to the fixed API
 * host (the key never enters a URL, a log line, or a result).
 *
 * TERMS, PLAINLY. These HTML pages are consumer pages, not documented
 * APIs. Nothing here bypasses a CAPTCHA, login wall, or challenge page:
 * a blocked source is reported as blocked and the next source is tried,
 * at one request per source per search. For sustained or commercial
 * volume a licensed search API remains the right tool.
 *
 * PARSING. Zero new dependencies. `cheerio` (already present) would work,
 * but loading a DOM stack for three known block shapes costs more than
 * the tolerant regex parsers below (~1 MB of `node_modules` even before
 * its transitive parsers; `happy-dom` is a dev-only test dependency and
 * ~9.6 MB on disk — neither belongs in this hot, shipped path). The
 * parsers are pure functions of the HTML string, exercised offline in
 * `keylessSearch.test.ts` against saved-shape fixtures.
 */

import { checkEgressUrl } from '../selfimpulse/security/guardrail'
import { safeEgressFetch } from '../selfimpulse/security/egressNet'

/** Per-source timeout ceiling: one slow source must never eat the search. */
export const KEYLESS_SEARCH_MAX_TIMEOUT_MS = 8000
/** Bodies larger than this are truncated before parsing; SERPs are far smaller. */
const MAX_BODY_CHARS = 1_000_000

export type KeylessSourceId = 'duckduckgo-html' | 'bing-html' | 'brave-html'

/** Every carrier `searchDefault` can try, keyed ones first when configured. */
export type SearchPlanSource = 'brave-api' | 'searxng' | KeylessSourceId

/** The keyless cascade, in order. Also the whole plan when no key is set. */
export const KEYLESS_SOURCE_IDS: readonly KeylessSourceId[] = [
  'duckduckgo-html',
  'bing-html',
  'brave-html'
]

export interface KeylessSearchResult {
  title: string
  url: string
  snippet: string
  engine: string
}

export interface SearchDefaultOpts {
  /** Brave Search API key. Sent as a header to the fixed API host only. */
  braveKey?: string
  /** User's own SearXNG root, e.g. "http://127.0.0.1:8888". Loopback allowed. */
  searxngRoot?: string
  /** Per-source timeout in ms; clamped to (0, 8000]. Default 8000. */
  timeoutMs?: number
  /**
   * Injected transport (tests, caller seams). When supplied it IS the
   * transport — the same semantics as `safeEgressFetch`'s `fetchImpl`,
   * whose hop record says `pinned: false`. Production callers omit it and
   * every request goes through `safeEgressFetch` (resolve, classify, pin,
   * manual redirects re-validated per hop).
   */
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>
}

export interface KeylessSearchOutcome {
  results: KeylessSearchResult[]
  engine: string
  source: SearchPlanSource
}

/** Clamps a requested per-source timeout into (0, 8000]; junk -> the ceiling. */
export function clampSearchTimeoutMs(timeoutMs: number | undefined): number {
  if (timeoutMs === undefined || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return KEYLESS_SEARCH_MAX_TIMEOUT_MS
  }
  return Math.min(KEYLESS_SEARCH_MAX_TIMEOUT_MS, Math.floor(timeoutMs))
}

/**
 * The default search plan. No API key configured -> the keyless cascade,
 * nothing else needed. A configured key/root goes first (it is the source
 * the user chose and pays for), and the keyless cascade remains behind it
 * so a keyed outage degrades to free search instead of no search.
 */
export function planDefaultSearch(opts: SearchPlanOpts = {}): SearchPlanSource[] {
  if (opts.braveKey?.trim()) return ['brave-api', ...KEYLESS_SOURCE_IDS]
  if (opts.searxngRoot?.trim()) return ['searxng', ...KEYLESS_SOURCE_IDS]
  return [...KEYLESS_SOURCE_IDS]
}

interface SearchPlanOpts {
  braveKey?: string
  searxngRoot?: string
}

/* ── small HTML helpers (no DOM, no dependencies) ───────────────────────── */

function decodeEntities(text: string): string {
  const fromCode = (code: number): string => {
    try {
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : ''
    } catch {
      return ''
    }
  }
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => fromCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => fromCode(parseInt(dec, 10)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&rsquo;/gi, "'")
    .replace(/&ldquo;/gi, '"')
    .replace(/&rdquo;/gi, '"')
    .replace(/&amp;/gi, '&')
}

function textFromHtml(html: string): string {
  const withoutBlocks = html.replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
  return decodeEntities(withoutBlocks.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
}

function attrValue(attrs: string, name: string): string {
  const doubleQuoted = attrs.match(new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, 'i'))
  if (doubleQuoted?.[1] !== undefined) return doubleQuoted[1]
  const singleQuoted = attrs.match(new RegExp(`\\b${name}\\s*=\\s*'([^']*)'`, 'i'))
  return singleQuoted?.[1] ?? ''
}

interface Anchor {
  attrs: string
  inner: string
  index: number
  end: number
}

function allAnchors(html: string): Anchor[] {
  const anchors: Anchor[] = []
  for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    anchors.push({ attrs: match[1], inner: match[2], index: match.index, end: match.index + match[0].length })
  }
  return anchors
}

function decodeBingRedirectParam(value: string): string | null {
  // Bing `/ck/a?u=a1<base64url>` — the leading `a1` is a fixed marker.
  const body = (value.startsWith('a1') ? value.slice(2) : value).replace(/-/g, '+').replace(/_/g, '/')
  const padded = body + '='.repeat((4 - (body.length % 4)) % 4)
  try {
    const bufferCtor = (globalThis as { Buffer?: typeof Buffer }).Buffer
    if (!bufferCtor) return null
    const decoded = bufferCtor.from(padded, 'base64').toString('utf8')
    return /^https?:\/\//i.test(decoded) ? decoded : null
  } catch {
    return null
  }
}

/**
 * Resolves one raw href to a usable result URL, or null when it is not one:
 * wrappers are unwrapped (DDG `uddg=`, Bing `ck/a`), cloaked links that
 * cannot be resolved without JavaScript (Brave `/go/v1#…`) are skipped,
 * and links back into the engine's own search pages are dropped.
 */
function resolveResultUrl(rawHref: string, base: string): string | null {
  const href = decodeEntities(rawHref.trim())
  if (!href) return null
  let url: URL
  try {
    url = new URL(href, base)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  const host = url.hostname.toLowerCase()

  const uddg = url.searchParams.get('uddg')
  if (uddg) {
    for (const candidate of [uddg, safeDecodeOnce(uddg)]) {
      if (/^https?:\/\//i.test(candidate)) {
        try {
          return new URL(candidate).toString()
        } catch {
          return null
        }
      }
    }
    return null
  }
  if (/(^|\.)bing\.com$/i.test(host) && url.pathname.startsWith('/ck/a')) {
    const decoded = decodeBingRedirectParam(url.searchParams.get('u') ?? '')
    return decoded
  }
  if (/(^|\.)brave\.com$/i.test(host)) return null
  if (/(^|\.)duckduckgo\.com$/i.test(host)) return null
  if (/(^|\.)bing\.com$/i.test(host) && /\/search/i.test(url.pathname)) return null
  return url.toString()
}

function safeDecodeOnce(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function clampLimit(limit: number): number {
  if (!Number.isFinite(limit)) return 8
  return Math.min(20, Math.max(1, Math.floor(limit)))
}

function pushResult(
  out: KeylessSearchResult[],
  seen: Set<string>,
  result: KeylessSearchResult,
  limit: number
): void {
  if (out.length >= limit) return
  if (!result.title || !result.url || seen.has(result.url)) return
  seen.add(result.url)
  out.push({
    title: result.title.slice(0, 240),
    url: result.url,
    snippet: result.snippet.slice(0, 400),
    engine: result.engine
  })
}

/* ── parsers: pure HTML/JSON -> results (exported for offline fixtures) ──── */

/**
 * DuckDuckGo HTML (`html.duckduckgo.com/html/`): each result is an
 * `a.result__a` title link (wrapped in a `uddg=` redirect) followed by an
 * `a.result__snippet`. The lite endpoint's `result-link`/`result-snippet`
 * spellings are accepted too. A rate-limit/challenge page has no such
 * anchors and parses to [] — the cascade's cue to move on.
 */
export function parseDuckDuckGoHtml(html: string, limit = 8): KeylessSearchResult[] {
  const max = clampLimit(limit)
  const out: KeylessSearchResult[] = []
  const seen = new Set<string>()
  const anchors = allAnchors(html)
  for (let i = 0; i < anchors.length && out.length < max; i += 1) {
    const anchor = anchors[i]
    const className = attrValue(anchor.attrs, 'class')
    if (!/\bresult(__a|-link)\b/.test(className)) continue
    const url = resolveResultUrl(attrValue(anchor.attrs, 'href'), 'https://html.duckduckgo.com/html/')
    if (!url) continue
    // The snippet is itself an anchor, so the segment runs to the NEXT
    // result anchor — not merely the next anchor, which is the snippet.
    let nextIndex = Math.min(html.length, anchor.end + 4000)
    for (let j = i + 1; j < anchors.length; j += 1) {
      if (/\bresult(__a|-link)\b/.test(attrValue(anchors[j].attrs, 'class'))) {
        nextIndex = anchors[j].index
        break
      }
    }
    const segment = html.slice(anchor.end, Math.min(nextIndex, anchor.end + 4000))
    const snippetMatch = segment.match(
      /<[^>]*\bclass="[^"]*(?:result__snippet|result-snippet)[^"]*"[^>]*>([\s\S]*?)<\//i
    )
    pushResult(
      out,
      seen,
      {
        title: textFromHtml(anchor.inner),
        url,
        snippet: snippetMatch ? textFromHtml(snippetMatch[1]) : '',
        engine: 'DuckDuckGo'
      },
      max
    )
  }
  return out
}

/**
 * Bing HTML: organic results are `li.b_algo` blocks; the title link is the
 * first `h2 > a`, the snippet the `.b_caption` (or line-clamp) paragraph.
 * A challenge shell has no `b_algo` blocks and parses to [].
 */
export function parseBingHtml(html: string, limit = 8): KeylessSearchResult[] {
  const max = clampLimit(limit)
  const out: KeylessSearchResult[] = []
  const seen = new Set<string>()
  const chunks = html.split(/<li\b[^>]*\bclass="[^"]*b_algo[^"]*"/i).slice(1)
  for (const chunk of chunks) {
    if (out.length >= max) break
    const head = chunk.slice(0, 6000)
    const titleMatch = head.match(/<h2\b[^>]*>\s*<a\b([^>]*)>([\s\S]*?)<\/a>/i)
    if (!titleMatch) continue
    const url = resolveResultUrl(attrValue(titleMatch[1], 'href'), 'https://www.bing.com/search')
    if (!url) continue
    const snippetMatch =
      head.match(/<p\b[^>]*\bclass="[^"]*(?:b_caption|b_lineclamp\d*)[^"]*"[^>]*>([\s\S]*?)<\/p>/i) ??
      head.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i)
    pushResult(
      out,
      seen,
      {
        title: textFromHtml(titleMatch[2]),
        url,
        snippet: snippetMatch ? textFromHtml(snippetMatch[1]) : '',
        engine: 'Bing'
      },
      max
    )
  }
  return out
}

/**
 * Brave HTML: results live in `div.snippet` blocks — a title anchor plus a
 * `snippet-description`. Generated class names churn, so the parser anchors
 * on that structural block and falls back to scanning external anchors.
 * Cloaked `/go/v1#…` links resolve to null and are skipped (see header).
 */
export function parseBraveHtml(html: string, limit = 8): KeylessSearchResult[] {
  const max = clampLimit(limit)
  const out: KeylessSearchResult[] = []
  const seen = new Set<string>()
  // `snippet` must be a whole class token — `snippet-description` (the
  // description div inside each block) must not start a chunk of its own.
  const chunks = html.split(/<div\b[^>]*\bclass="(?:[^"]*\s)?snippet(?:\s[^"]*)?"/i).slice(1)
  for (const chunk of chunks) {
    if (out.length >= max) break
    const head = chunk.slice(0, 6000)
    const anchor = head.match(/<a\b([^>]*)>([\s\S]*?)<\/a>/i)
    if (!anchor) continue
    const url = resolveResultUrl(attrValue(anchor[1], 'href'), 'https://search.brave.com/search')
    if (!url) continue
    const descriptionMatch = head.match(
      /<div\b[^>]*\bclass="[^"]*snippet-description[^"]*"[^>]*>([\s\S]*?)<\/div>/i
    )
    const titleHtml = anchor[2].replace(
      /<div\b[^>]*\bclass="[^"]*snippet-description[^"]*"[^>]*>[\s\S]*?<\/div>/i,
      ' '
    )
    const snippet =
      (descriptionMatch ? textFromHtml(descriptionMatch[1]) : '') ||
      textFromHtml(head.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i)?.[1] ?? '')
    pushResult(out, seen, { title: textFromHtml(titleHtml), url, snippet, engine: 'Brave' }, max)
  }
  if (out.length > 0) return out
  // Structural blocks gone (markup churn or a challenge page): one tolerant
  // pass over external anchors, requiring a real title's worth of text.
  const anchors = allAnchors(html)
  for (let i = 0; i < anchors.length && out.length < max; i += 1) {
    const anchor = anchors[i]
    const url = resolveResultUrl(attrValue(anchor.attrs, 'href'), 'https://search.brave.com/search')
    if (!url) continue
    const title = textFromHtml(anchor.inner)
    if (title.length < 10) continue
    const nextIndex = anchors[i + 1]?.index ?? Math.min(html.length, anchor.end + 2000)
    const segment = html.slice(anchor.end, Math.min(nextIndex, anchor.end + 2000))
    pushResult(
      out,
      seen,
      { title, url, snippet: textFromHtml(segment).slice(0, 400), engine: 'Brave' },
      max
    )
  }
  return out
}

/** Brave Search API JSON (`web.results[]`) — only reached with a configured key. */
export function parseBraveApiJson(json: unknown, limit = 8): KeylessSearchResult[] {
  const max = clampLimit(limit)
  const rows = (json as { web?: { results?: unknown } })?.web?.results
  if (!Array.isArray(rows)) return []
  const out: KeylessSearchResult[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    if (out.length >= max) break
    const entry = row as { title?: unknown; url?: unknown; description?: unknown }
    const url = typeof entry.url === 'string' ? resolveResultUrl(entry.url, 'https://search.brave.com/') : null
    if (!url) continue
    pushResult(
      out,
      seen,
      {
        title: typeof entry.title === 'string' ? entry.title.trim() : '',
        url,
        snippet: typeof entry.description === 'string' ? entry.description.trim() : '',
        engine: 'Brave'
      },
      max
    )
  }
  return out
}

/** Self-hosted SearXNG JSON (`results[]`) — only reached with a configured root. */
export function parseSearxngJson(json: unknown, limit = 8): KeylessSearchResult[] {
  const max = clampLimit(limit)
  const rows = (json as { results?: unknown })?.results
  if (!Array.isArray(rows)) return []
  const out: KeylessSearchResult[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    if (out.length >= max) break
    const entry = row as { title?: unknown; url?: unknown; content?: unknown }
    const url = typeof entry.url === 'string' ? resolveResultUrl(entry.url, 'https://searxng.example/') : null
    if (!url) continue
    pushResult(
      out,
      seen,
      {
        title: typeof entry.title === 'string' ? entry.title.trim() : '',
        url,
        snippet: typeof entry.content === 'string' ? entry.content.trim() : '',
        engine: 'SearXNG'
      },
      max
    )
  }
  return out
}

/* ── the cascade ─────────────────────────────────────────────────────────── */

const BROWSER_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  // A desktop UA + browser Accept is what separates a 200 from DDG's 202
  // anomaly page in current reports; both headers are load-bearing.
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9'
}

interface SourceSpec {
  label: string
  buildUrl: (query: string) => string
  headers: Record<string, string>
  parseBody: (body: string, limit: number) => KeylessSearchResult[]
  /** Self-hosted roots may be loopback; fixed public hosts may not (egress). */
  allowLoopback: boolean
}

function htmlSourceSpec(source: KeylessSourceId): SourceSpec {
  if (source === 'duckduckgo-html') {
    return {
      label: 'DuckDuckGo HTML',
      buildUrl: (q) => `https://html.duckduckgo.com/html/?${new URLSearchParams({ q }).toString()}`,
      headers: BROWSER_HEADERS,
      parseBody: parseDuckDuckGoHtml,
      allowLoopback: false
    }
  }
  if (source === 'bing-html') {
    return {
      label: 'Bing HTML',
      buildUrl: (q) =>
        `https://www.bing.com/search?${new URLSearchParams({ q, count: '20' }).toString()}`,
      headers: BROWSER_HEADERS,
      parseBody: parseBingHtml,
      allowLoopback: false
    }
  }
  return {
    label: 'Brave HTML',
    buildUrl: (q) =>
      `https://search.brave.com/search?${new URLSearchParams({ q, source: 'web', offset: '0' }).toString()}`,
    headers: BROWSER_HEADERS,
    parseBody: parseBraveHtml,
    allowLoopback: false
  }
}

async function fetchBodyWithin(spec: SourceSpec, url: string, timeoutMs: number, opts: SearchDefaultOpts): Promise<string> {
  const transport: (u: string, init: RequestInit) => Promise<Response> =
    opts.fetchImpl ??
    ((u, init) =>
      safeEgressFetch(u, { ...init, allowLoopback: spec.allowLoopback, maxRedirects: 3 }))
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new Error(`timeout ${timeoutMs}ms`))
    }, timeoutMs)
  })
  const work = (async (): Promise<string> => {
    const response = await transport(url, {
      headers: spec.headers,
      signal: controller.signal,
      redirect: 'manual'
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return (await response.text()).slice(0, MAX_BODY_CHARS)
  })()
  work.catch(() => undefined)
  try {
    return await Promise.race([work, timeout])
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error(`timeout ${timeoutMs}ms`, { cause: error })
    }
    throw error
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

async function runSource(
  source: SearchPlanSource,
  query: string,
  limit: number,
  timeoutMs: number,
  opts: SearchDefaultOpts
): Promise<KeylessSearchResult[]> {
  if (source === 'brave-api') {
    const key = opts.braveKey?.trim() ?? ''
    const spec: SourceSpec = {
      label: 'Brave (API)',
      buildUrl: (q) =>
        `https://api.search.brave.com/res/v1/web/search?${new URLSearchParams({ q, count: String(limit) }).toString()}`,
      // The configured key travels only as this header, to this fixed host.
      headers: { Accept: 'application/json', 'X-Subscription-Token': key },
      parseBody: (body, lim) => parseBraveApiJson(JSON.parse(body) as unknown, lim),
      allowLoopback: false
    }
    return spec.parseBody(await fetchBodyWithin(spec, spec.buildUrl(query), timeoutMs, opts), limit)
  }
  if (source === 'searxng') {
    const root = (opts.searxngRoot ?? '').trim().replace(/\/+$/, '')
    // The user-chosen host gets the string half of the egress gate here;
    // the resolved-address half runs inside safeEgressFetch per hop.
    const verdict = checkEgressUrl(`${root}/search`, { allowLoopback: true })
    if (!verdict.ok) throw new Error(`egress refused: ${verdict.reason}`)
    const spec: SourceSpec = {
      label: 'SearXNG (self-hosted)',
      buildUrl: (q) => `${root}/search?${new URLSearchParams({ q, format: 'json' }).toString()}`,
      headers: { Accept: 'application/json' },
      parseBody: (body, lim) => parseSearxngJson(JSON.parse(body) as unknown, lim),
      allowLoopback: true
    }
    return spec.parseBody(await fetchBodyWithin(spec, spec.buildUrl(query), timeoutMs, opts), limit)
  }
  const spec = htmlSourceSpec(source)
  return spec.parseBody(await fetchBodyWithin(spec, spec.buildUrl(query), timeoutMs, opts), limit)
}

function sourceLabel(source: SearchPlanSource): string {
  if (source === 'brave-api') return 'Brave (API)'
  if (source === 'searxng') return 'SearXNG (self-hosted)'
  return htmlSourceSpec(source).label
}

function failureReason(error: unknown, timeoutMs: number): string {
  if (error instanceof Error && error.name === 'AbortError') return `timeout ${timeoutMs}ms`
  const message = error instanceof Error ? error.message : String(error)
  return message.slice(0, 160)
}

/**
 * Searches the web with no API key and no browser install. Sources are
 * tried in plan order, each with its own bounded timeout; the first source
 * that returns parseable results wins. Throws an aggregate error naming
 * every source's failure (status/timeout/parse-empty only — never the
 * query, a URL, or a key) when no source answers.
 */
export async function searchDefault(
  query: string,
  limit = 8,
  opts: SearchDefaultOpts = {}
): Promise<KeylessSearchOutcome> {
  const trimmed = query.trim()
  if (!trimmed) throw new Error('No search query given.')
  const max = clampLimit(limit)
  const timeoutMs = clampSearchTimeoutMs(opts.timeoutMs)
  const failures: string[] = []
  let lastError: unknown = null
  for (const source of planDefaultSearch(opts)) {
    const label = sourceLabel(source)
    try {
      const results = await runSource(source, trimmed, max, timeoutMs, opts)
      if (results.length > 0) return { results, engine: label, source }
      failures.push(`${label}: no results parsed`)
      lastError ??= new Error(`${label}: no results parsed`)
    } catch (error) {
      failures.push(`${label}: ${failureReason(error, timeoutMs)}`)
      lastError = error
    }
  }
  throw new Error(`Keyless search failed (${failures.join('; ')})`, { cause: lastError ?? undefined })
}
