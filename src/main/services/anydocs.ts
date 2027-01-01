import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { safeEgressFetch } from '../selfimpulse/security/egressNet'
import {
  collectLinks,
  documentTitle,
  firstByTag,
  getAttribute,
  largestTextBlock,
  mainContentRoot,
  metaContent,
  parseHtml,
  removeElements,
  textOf,
  toMarkdown
} from './htmlExtract'

/**
 * Markup that never carries documentation content: chrome, forms, and
 * banner/sidebar/footer/cookie furniture.
 */
const DOCUMENTATION_NOISE_TAGS = new Set([
  'script',
  'style',
  'noscript',
  'svg',
  'iframe',
  'form',
  'button',
  'nav',
  'header',
  'footer'
])

const DOCUMENTATION_NOISE_CLASS_SUBSTRINGS = ['sidebar', 'footer', 'cookie', 'banner']

function sanitizeFileName(name: string): string {
  return name.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').replace(/\s+/g, '-').slice(0, 80)
}

export interface AnyDocsScrapeOptions {
  url: string
  formats?: ('markdown' | 'html')[]
  onlyMainContent?: boolean
  timeoutMs?: number
  apiKey?: string
  apiUrl?: string
}

export interface AnyDocsScrapedPage {
  url: string
  title: string
  description?: string
  markdown: string
  links?: string[]
  metadata?: Record<string, unknown>
  source: 'firecrawl_api' | 'builtin_offline_engine'
}

export interface AnyDocsCrawlOptions {
  url: string
  limit?: number
  maxDepth?: number
  pathPrefix?: string
  saveToWorkspacePath?: string
  apiKey?: string
  apiUrl?: string
}

export interface AnyDocsCrawlResult {
  baseUrl: string
  totalCrawled: number
  pages: AnyDocsScrapedPage[]
  savedFiles?: string[]
  durationMs: number
}

export interface AnyDocsMapResult {
  url: string
  links: string[]
  total: number
}

export interface AnyDocsServiceStatus {
  hasApiKey: boolean
  apiUrl: string
  activeEngine: 'firecrawl_api' | 'builtin_offline_engine'
}

export class AnyDocsService {
  private customApiKey?: string
  private customApiUrl?: string
  private fetchFn?: typeof fetch

  constructor(apiKey?: string, apiUrl?: string, fetchFn?: typeof fetch) {
    this.customApiKey = apiKey || process.env['FIRECRAWL_API_KEY']
    this.customApiUrl = apiUrl || process.env['FIRECRAWL_API_URL'] || 'https://api.firecrawl.dev/v1'
    this.fetchFn = fetchFn
  }

  setApiKey(key?: string): void {
    this.customApiKey = key
  }

  setApiUrl(url?: string): void {
    this.customApiUrl = url || 'https://api.firecrawl.dev/v1'
  }

  getStatus(): AnyDocsServiceStatus {
    const hasKey = Boolean(this.customApiKey || process.env['FIRECRAWL_API_KEY'])
    return {
      hasApiKey: hasKey,
      apiUrl: this.customApiUrl || 'https://api.firecrawl.dev/v1',
      activeEngine: hasKey ? 'firecrawl_api' : 'builtin_offline_engine'
    }
  }

  /**
   * Scrapes any documentation URL into clean Markdown.
   * Uses Firecrawl API if configured, otherwise automatically uses the built-in offline engine.
   */
  async scrapeDoc(options: AnyDocsScrapeOptions): Promise<AnyDocsScrapedPage> {
    const apiKey = options.apiKey || this.customApiKey || process.env['FIRECRAWL_API_KEY']
    const apiUrl = options.apiUrl || this.customApiUrl || process.env['FIRECRAWL_API_URL'] || 'https://api.firecrawl.dev/v1'

    if (apiKey) {
      try {
        const page = await this.scrapeWithFirecrawlApi(options.url, apiKey, apiUrl, options.timeoutMs ?? 30000, Boolean(options.apiKey), options.onlyMainContent !== false)
        return page
      } catch (err) {
        console.warn('[anydocs] Firecrawl API scrape failed, falling back to built-in offline engine:', err)
      }
    }

    return this.scrapeWithBuiltinEngine(options.url, options.timeoutMs ?? 25000)
  }

  /**
   * Deep-crawls a documentation website or API reference guide by URL, extracting pages.
   */
  async crawlDocs(options: AnyDocsCrawlOptions): Promise<AnyDocsCrawlResult> {
    const start = Date.now()
    const limit = Math.min(Math.max(options.limit ?? 10, 1), 50)
    const apiKey = options.apiKey || this.customApiKey || process.env['FIRECRAWL_API_KEY']
    const apiUrl = options.apiUrl || this.customApiUrl || process.env['FIRECRAWL_API_URL'] || 'https://api.firecrawl.dev/v1'

    let pages: AnyDocsScrapedPage[]

    if (apiKey) {
      try {
        pages = await this.crawlWithFirecrawlApi(options.url, limit, apiKey, apiUrl, Boolean(options.apiKey))
      } catch (err) {
        console.warn('[anydocs] Firecrawl API crawl failed, falling back to built-in crawler:', err)
        pages = await this.crawlWithBuiltinEngine(options.url, limit, options.pathPrefix)
      }
    } else {
      pages = await this.crawlWithBuiltinEngine(options.url, limit, options.pathPrefix)
    }

    const savedFiles: string[] = []
    if (options.saveToWorkspacePath && existsSync(options.saveToWorkspacePath)) {
      const docsDir = join(options.saveToWorkspacePath, 'docs')
      mkdirSync(docsDir, { recursive: true })

      for (let i = 0; i < pages.length; i++) {
        const page = pages[i]
        const cleanTitle = sanitizeFileName(page.title || `doc-${i + 1}`)
        const fileName = `${String(i + 1).padStart(2, '0')}-${cleanTitle}.md`
        const filePath = join(docsDir, fileName)

        const fileContent = [
          `# ${page.title}`,
          `> Source: ${page.url}`,
          page.description ? `> Description: ${page.description}` : '',
          '',
          page.markdown
        ].filter(Boolean).join('\n')

        try {
          writeFileSync(filePath, fileContent, 'utf8')
          savedFiles.push(filePath)
        } catch {
          // ignore disk write errors
        }
      }
    }

    return {
      baseUrl: options.url,
      totalCrawled: pages.length,
      pages,
      savedFiles: savedFiles.length ? savedFiles : undefined,
      durationMs: Date.now() - start
    }
  }

  /**
   * Discover and map all documentation URLs under a documentation site root.
   */
  async mapDocs(url: string, apiKey?: string, apiUrl?: string): Promise<AnyDocsMapResult> {
    const key = apiKey || this.customApiKey || process.env['FIRECRAWL_API_KEY']
    const endpoint = apiUrl || this.customApiUrl || process.env['FIRECRAWL_API_URL'] || 'https://api.firecrawl.dev/v1'

    if (key) {
      try {
        const response = await safeEgressFetch(`${endpoint.replace(/\/+$/, '')}/map`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...this.authHeaders(endpoint, key, Boolean(apiKey))
          },
          body: JSON.stringify({ url }),
          signal: AbortSignal.timeout(20000)
        })

        if (response.ok) {
          const data = (await response.json()) as { success?: boolean; links?: string[] }
          if (data && Array.isArray(data.links)) {
            return {
              url,
              links: data.links,
              total: data.links.length
            }
          }
        }
      } catch {
        // fallback to builtin
      }
    }

    // Built-in URL discovery
    const page = await this.scrapeWithBuiltinEngine(url, 15000)
    const links = (page.links ?? []).filter((link) => {
      try {
        const target = new URL(link)
        const root = new URL(url)
        return target.hostname === root.hostname
      } catch {
        return false
      }
    })

    return {
      url,
      links,
      total: links.length
    }
  }

  /**
   * The stored key is a secret the operator configured; it must never ride a
   * request to a caller-chosen endpoint. Attach it only when this call itself
   * supplied the key, or the endpoint is the Firecrawl cloud host.
   */
  private authHeaders(apiUrl: string, apiKey: string, explicitKey: boolean): Record<string, string> {
    try {
      if (!explicitKey && new URL(apiUrl).hostname !== 'api.firecrawl.dev') return {}
    } catch {
      return {}
    }
    return { Authorization: `Bearer ${apiKey}` }
  }

  private async scrapeWithFirecrawlApi(
    url: string,
    apiKey: string,
    apiUrl: string,
    timeoutMs: number,
    explicitKey: boolean,
    onlyMainContent: boolean
  ): Promise<AnyDocsScrapedPage> {
    const endpoint = `${apiUrl.replace(/\/+$/, '')}/scrape`
    const response = await safeEgressFetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...this.authHeaders(apiUrl, apiKey, explicitKey)
      },
      body: JSON.stringify({
        url,
        formats: ['markdown'],
        onlyMainContent
      }),
      signal: AbortSignal.timeout(timeoutMs)
    })

    if (!response.ok) {
      throw new Error(`Firecrawl API HTTP ${response.status}: ${response.statusText}`)
    }

    const payload = (await response.json()) as {
      success?: boolean
      data?: {
        markdown?: string
        metadata?: {
          title?: string
          description?: string
          sourceURL?: string
          [key: string]: unknown
        }
      }
    }

    const data = payload.data
    const markdown = data?.markdown?.trim() || ''
    const title = data?.metadata?.title || 'Documentation'
    const description = data?.metadata?.description

    return {
      url,
      title,
      description,
      markdown,
      metadata: data?.metadata,
      source: 'firecrawl_api'
    }
  }

  private async crawlWithFirecrawlApi(
    url: string,
    limit: number,
    apiKey: string,
    apiUrl: string,
    explicitKey: boolean
  ): Promise<AnyDocsScrapedPage[]> {
    const endpoint = `${apiUrl.replace(/\/+$/, '')}/crawl`
    const startResponse = await safeEgressFetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...this.authHeaders(apiUrl, apiKey, explicitKey)
      },
      body: JSON.stringify({
        url,
        limit,
        scrapeOptions: {
          formats: ['markdown'],
          onlyMainContent: true
        }
      }),
      signal: AbortSignal.timeout(20000)
    })

    if (!startResponse.ok) {
      throw new Error(`Firecrawl crawl init failed: HTTP ${startResponse.status}`)
    }

    const startData = (await startResponse.json()) as { id?: string }
    const crawlId = startData.id
    if (!crawlId) {
      throw new Error('No crawl ID returned by Firecrawl')
    }

    // Poll for completion (up to 30s)
    const pollEndpoint = `${endpoint}/${crawlId}`
    const deadline = Date.now() + 30000
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 2000))
      const statusRes = await safeEgressFetch(pollEndpoint, {
        headers: this.authHeaders(apiUrl, apiKey, explicitKey),
        signal: AbortSignal.timeout(10000)
      })

      if (statusRes.ok) {
        const body = (await statusRes.json()) as {
          status?: string
          data?: Array<{
            markdown?: string
            metadata?: { title?: string; description?: string; sourceURL?: string }
          }>
        }

        if (body.status === 'failed') {
          throw new Error('Firecrawl crawl failed on the service side')
        }

        if (body.status === 'completed' && Array.isArray(body.data)) {
          return body.data.map((item) => ({
            url: item.metadata?.sourceURL || url,
            title: item.metadata?.title || 'Documentation Page',
            description: item.metadata?.description,
            markdown: item.markdown || '',
            source: 'firecrawl_api'
          }))
        }
      }
    }

    throw new Error('Firecrawl crawl polling timed out')
  }

  /**
   * Clean, deterministic offline documentation scraper built on the
   * first-party HTML extractor: semantic content selection, markdown output.
   */
  async scrapeWithBuiltinEngine(url: string, timeoutMs: number): Promise<AnyDocsScrapedPage> {
    const doFetch = this.fetchFn || (safeEgressFetch as unknown as typeof fetch)
    const response = await doFetch(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 AnyDocs/1.0',
        Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9'
      },
      signal: AbortSignal.timeout(timeoutMs)
    })

    if (!response.ok) {
      throw new Error(`Failed to fetch doc URL: HTTP ${response.status}`)
    }

    const document = await parseHtml(await response.text())

    // Remove scripts, styles, forms, ads, cookie banners, navigation sidebars
    removeElements(document, (element) => {
      if (DOCUMENTATION_NOISE_TAGS.has(element.tagName)) return true
      const role = getAttribute(element, 'role')
      if (role === 'banner' || role === 'navigation') return true
      const classes = getAttribute(element, 'class') ?? ''
      return DOCUMENTATION_NOISE_CLASS_SUBSTRINGS.some((fragment) => classes.includes(fragment))
    })

    const heading = firstByTag(document, 'h1')
    const rawTitle =
      documentTitle(document) || (heading ? textOf(heading).trim() : '') || 'Documentation'
    const title = rawTitle.replace(/\s+/g, ' ').replace(/\s+[-|·].*$/, '')
    const description = metaContent(document, 'description')?.trim()

    // Prefer an explicit content container; otherwise let the text heuristic
    // pick the block that actually holds the page's prose.
    const mainElement = mainContentRoot(document) ?? largestTextBlock(document)

    // Extract links from the content container before serializing it.
    const links: string[] = []
    const seenLinks = new Set<string>()
    for (const link of collectLinks(mainElement)) {
      try {
        const absolute = new URL(link.href, url).href
        if (!seenLinks.has(absolute) && /^https?:/i.test(absolute)) {
          seenLinks.add(absolute)
          links.push(absolute)
        }
      } catch {
        // invalid url
      }
    }

    const markdown = toMarkdown(mainElement)

    return {
      url,
      title,
      description,
      markdown: markdown || textOf(mainElement).trim().slice(0, 15000),
      links,
      source: 'builtin_offline_engine'
    }
  }

  private async crawlWithBuiltinEngine(
    startUrl: string,
    limit: number,
    pathPrefix?: string
  ): Promise<AnyDocsScrapedPage[]> {
    const queue = [startUrl]
    const visited = new Set<string>()
    const pages: AnyDocsScrapedPage[] = []

    const root = new URL(startUrl)
    const effectivePrefix = pathPrefix || root.pathname.replace(/\/+$/, '')

    while (queue.length > 0 && pages.length < limit) {
      const currentUrl = queue.shift()!
      if (visited.has(currentUrl)) continue
      visited.add(currentUrl)

      try {
        const page = await this.scrapeWithBuiltinEngine(currentUrl, 15000)
        pages.push(page)

        if (pages.length < limit && page.links) {
          for (const link of page.links) {
            try {
              const parsed = new URL(link)
              if (
                parsed.hostname === root.hostname &&
                parsed.pathname.startsWith(effectivePrefix) &&
                !visited.has(parsed.href) &&
                !queue.includes(parsed.href)
              ) {
                queue.push(parsed.href)
              }
            } catch {
              // ignore invalid URL
            }
          }
        }
      } catch (err) {
        console.warn(`[anydocs] error crawling ${currentUrl}:`, err)
      }
    }

    return pages
  }
}

export const anydocsService = new AnyDocsService()
