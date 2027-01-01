/**
 * Web capability adapters for the Work engine.
 *
 * Search goes through the app's existing always-on stealth search router;
 * page reading goes through the app's egress guard and the same HTML reader
 * used by `web_fetch`. The engine sees only its narrow ports, so it cannot
 * tell whether the result came from a browser engine or a guarded request.
 */

import { safeEgressFetch } from '../selfimpulse/security/egressNet'
import { stealthSearchRouter } from '../services/stealthBrowser'
import { readResponseText } from '../util'
import { guardRetrievedContent } from '../security/contentGuard'
import {
  documentTitle,
  firstByTag,
  parseHtml,
  readableText,
  removeElements
} from '../services/htmlExtract'
import type { PageReaderTransport, SearchHit, WebSearchTransport } from './engine/host/web'

const MAX_PAGE_BYTES = 2_000_000
const MAX_PAGE_TEXT = 160_000

/** Markup that never carries readable page text. */
const NON_CONTENT_TAGS = new Set(['script', 'style', 'noscript', 'svg', 'iframe'])

function hostNameOf(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

export const coWorkWebSearch: WebSearchTransport = {
  async search(args): Promise<SearchHit[]> {
    const outcome = await stealthSearchRouter.search(args.query, Math.min(Math.max(args.num ?? 8, 1), 20))
    return outcome.results.map((result, index) => ({
      url: result.url,
      name: guardRetrievedContent({
        content: result.title,
        tool: 'web_search',
        sideEffect: 'network',
        source: result.url,
        alwaysTag: true
      }).content,
      snippet: guardRetrievedContent({
        content: result.snippet,
        tool: 'web_search',
        sideEffect: 'network',
        source: result.url,
        alwaysTag: true
      }).content,
      hostName: hostNameOf(result.url),
      rank: index + 1,
      date: result.publishedDate ?? ''
    }))
  }
}

export const coWorkPageReader: PageReaderTransport = {
  async read(url) {
    try {
      const response = await safeEgressFetch(url, {
        headers: {
          Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
        },
        signal: AbortSignal.timeout(30_000)
      })
      if (!response.ok) {
        return {
          ok: false,
          code: 'http_error',
          message: `The page answered HTTP ${response.status}.`
        }
      }
      const contentType = response.headers.get('content-type') ?? ''
      const body = await readResponseText(response, MAX_PAGE_BYTES)
      if (!contentType.includes('html')) {
        const guarded = guardRetrievedContent({
          content: body.slice(0, MAX_PAGE_TEXT),
          tool: 'web_fetch',
          sideEffect: 'network',
          source: url,
          alwaysTag: true
        })
        return {
          ok: true,
          title: hostNameOf(url),
          text: guarded.content,
          status: response.status
        }
      }
      const document = await parseHtml(body)
      const title = documentTitle(document) || hostNameOf(url)
      removeElements(document, (element) => NON_CONTENT_TAGS.has(element.tagName))
      const pageBody = firstByTag(document, 'body')
      const text = readableText(pageBody ?? document).slice(0, MAX_PAGE_TEXT)
      const guarded = guardRetrievedContent({
        content: text,
        tool: 'web_fetch',
        sideEffect: 'network',
        source: url,
        alwaysTag: true
      })
      return { ok: true, title, text: guarded.content, status: response.status }
    } catch (error) {
      return {
        ok: false,
        code: 'read_failed',
        message: error instanceof Error ? error.message : String(error)
      }
    }
  }
}
